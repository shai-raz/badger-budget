import {
    BadRequestException,
    Injectable,
    Logger,
    NotFoundException,
    UnauthorizedException,
    ConflictException,
    ForbiddenException,
} from "@nestjs/common";
import { JsonWebTokenError, JwtService } from "@nestjs/jwt";
import { PrismaService } from "../prisma/prisma.service";
import { AccountsService } from "../accounts/accounts.service";
import { DemoService } from "../demo/demo.service";
import { DEMO_EMAIL } from "../demo/demo-data.constants";
import * as bcrypt from "bcrypt";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { UpdateMeDto } from "./dto/update-me.dto";
import { UpdateUserSettingsDto } from "./dto/update-user-settings.dto";
import { loadUserSettings, parseUserSettings } from "./user-settings";
import { JwtPayload } from "./interfaces/jwt-payload.interface";
import { AuthResponse } from "./interfaces/auth-response.interface";
import { AUTH_USER_SELECT, toAuthUser, type AuthUser } from "./auth-user";
import { isGoogleAuthConfigured } from "./google-auth.config";
import { RegistrationPolicyService } from "./registration-policy.service";
import { OAuth2Client } from "google-auth-library";
import axios from "axios";
import { DEFAULT_CURRENCY_CODE, USER_SETTINGS_MAX_BYTES } from "@badger/shared-data";
import type { IUserSettings } from "@badger/types";
import type { Prisma } from "@prisma/client";

@Injectable()
export class AuthService {
    private googleClient: OAuth2Client;
    private readonly logger = new Logger(AuthService.name);

    constructor(
        private prisma: PrismaService,
        private jwtService: JwtService,
        private accountsService: AccountsService,
        private demoService: DemoService,
        private registrationPolicy: RegistrationPolicyService,
    ) {
        this.googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);
    }

    /** Every cash account must have a currency, so the signup "Cash" account gets the default one (ILS). */
    private async createDefaultCashAccount(tx: Prisma.TransactionClient, userId: string): Promise<void> {
        const currency = await tx.currency.findUnique({
            where: { code: DEFAULT_CURRENCY_CODE },
            select: { id: true },
        });
        if (!currency) {
            throw new Error(`Default currency ${DEFAULT_CURRENCY_CODE} is missing; run the seeds`);
        }
        await tx.account.create({
            data: {
                userId,
                name: "Cash",
                type: "cash",
                icon: "wallet",
                color: "#64748B",
                currencyId: currency.id,
            },
        });
    }

    async register(registerDto: RegisterDto): Promise<AuthResponse> {
        // Before the email lookup, so a closed instance doesn't reveal which emails exist
        await this.registrationPolicy.assertRegistrationOpen();

        // Check if user already exists
        const existingUser = await this.prisma.user.findUnique({
            where: { email: registerDto.email },
        });

        if (existingUser) {
            throw new ConflictException("Email already registered");
        }

        // Hash password
        const hashedPassword = await bcrypt.hash(registerDto.password, 10);

        // Create user and default cash account in a transaction
        const user = await this.prisma.$transaction(async (tx) => {
            await this.registrationPolicy.lockAndAssert(tx);
            const role = await this.registrationPolicy.roleForNewUser(tx, registerDto.email);

            const newUser = await tx.user.create({
                data: {
                    email: registerDto.email,
                    password: hashedPassword,
                    firstName: registerDto.firstName,
                    lastName: registerDto.lastName,
                    role,
                    // New users have no legacy data, so mark as already backfilled
                    currencyBackfilledAt: new Date(),
                },
            });

            // Create default cash account
            await this.createDefaultCashAccount(tx, newUser.id);

            return newUser;
        });

        // Generate tokens
        return this.generateTokens(user.id, user.email);
    }

    async login(loginDto: LoginDto): Promise<AuthResponse> {
        // Find user
        const user = await this.prisma.user.findUnique({
            where: { email: loginDto.email },
        });

        if (!user || !user.password) {
            throw new UnauthorizedException("Invalid credentials");
        }

        // Verify password
        const isPasswordValid = await bcrypt.compare(loginDto.password, user.password);

        if (!isPasswordValid) {
            throw new UnauthorizedException("Invalid credentials");
        }

        if (user.email === DEMO_EMAIL) {
            await this.refreshDemoData(user.id);
        }

        // Generate tokens
        return this.generateTokens(user.id, user.email);
    }

    private async refreshDemoData(userId: string): Promise<void> {
        try {
            await this.demoService.topUpIfStale(userId);
        } catch (error) {
            this.logger.error(
                "Demo data top-up failed; continuing login",
                error instanceof Error ? error.stack : String(error),
            );
        }
    }

    /**
     * 401 only when the token is invalid (bad signature, expired, unknown, or already rotated). Any other failure,
     * such as a database error, propagates as a 500 so the client does not treat it as a rejected session.
     */
    async refreshTokens(refreshToken: string): Promise<AuthResponse> {
        let payload: JwtPayload;
        try {
            payload = this.jwtService.verify<JwtPayload>(refreshToken, {
                secret: process.env.JWT_REFRESH_SECRET,
            });
        } catch (error) {
            // TokenExpiredError and NotBeforeError both extend JsonWebTokenError.
            if (error instanceof JsonWebTokenError) {
                throw new UnauthorizedException("Invalid refresh token");
            }
            throw error;
        }

        // Check if refresh token exists in DB
        const storedToken = await this.prisma.refreshToken.findFirst({
            where: {
                token: refreshToken,
                userId: payload.sub,
                expiresAt: { gt: new Date() },
            },
        });

        if (!storedToken) {
            throw new UnauthorizedException("Invalid refresh token");
        }

        // Get user
        const user = await this.prisma.user.findUnique({
            where: { id: payload.sub },
        });

        if (!user) {
            throw new UnauthorizedException("Invalid refresh token");
        }

        // Delete old refresh token. A count of 0 means a concurrent refresh already rotated it.
        const { count } = await this.prisma.refreshToken.deleteMany({
            where: { id: storedToken.id },
        });

        if (count === 0) {
            throw new UnauthorizedException("Invalid refresh token");
        }

        // Generate new tokens
        return this.generateTokens(user.id, user.email);
    }

    /**
     * The demo account is shared, so its preferences and settings are never saved: one visitor's theme or import
     * setting would change it for everyone.
     */
    async updateMe(user: AuthUser, dto: UpdateMeDto): Promise<AuthUser> {
        if (user.isDemo || dto.colorTheme === undefined) {
            return user;
        }
        const row = await this.prisma.user.update({
            where: { id: user.id },
            data: { colorTheme: dto.colorTheme },
            select: AUTH_USER_SELECT,
        });
        return toAuthUser(row);
    }

    async getSettings(userId: string): Promise<IUserSettings> {
        return loadUserSettings(this.prisma, userId);
    }

    /**
     * Merges the defined keys into User.settings in a single statement, so concurrent PATCHes of different keys both
     * persist. The raw UPDATE bypasses @updatedAt, so updated_at is set here. No retry loop on purpose: a size-cap
     * miss is a client error, and a lost race is not worth a read-modify-write loop.
     */
    async updateSettings(user: AuthUser, dto: UpdateUserSettingsDto): Promise<IUserSettings> {
        const patch: Partial<IUserSettings> = {};
        if (dto.unmatchedImportCategory !== undefined) {
            patch.unmatchedImportCategory = dto.unmatchedImportCategory;
        }
        if (user.isDemo || Object.keys(patch).length === 0) {
            return this.getSettings(user.id);
        }
        const json = JSON.stringify(patch);
        const rows = await this.prisma.$queryRaw<{ settings: Prisma.JsonValue }[]>`
            UPDATE users SET settings = settings || ${json}::jsonb, updated_at = (now() AT TIME ZONE 'UTC')
            WHERE id = ${user.id}::uuid
              AND octet_length((settings || ${json}::jsonb)::text) <= ${USER_SETTINGS_MAX_BYTES}
            RETURNING settings`;
        if (rows.length === 0) {
            throw new BadRequestException("Settings exceed the size limit");
        }
        return parseUserSettings(rows[0].settings);
    }

    async logout(userId: string, refreshToken: string): Promise<void> {
        // Delete refresh token from DB
        await this.prisma.refreshToken.deleteMany({
            where: {
                userId,
                token: refreshToken,
            },
        });
    }

    async validateUser(email: string, password: string): Promise<any> {
        const user = await this.prisma.user.findUnique({
            where: { email },
        });

        if (user && user.password) {
            const isPasswordValid = await bcrypt.compare(password, user.password);
            if (isPasswordValid) {
                const { password: _, ...result } = user;
                return result;
            }
        }
        return null;
    }

    async validateGoogleUser(profile: any): Promise<any> {
        // Find or create user from Google profile
        let user = await this.prisma.user.findUnique({
            where: { email: profile.emails[0].value },
        });

        if (!user) {
            await this.registrationPolicy.assertRegistrationOpen();
            // Create new user from Google profile, with its default cash account, in one transaction
            const email = profile.emails[0].value;
            user = await this.prisma.$transaction(async (tx) => {
                await this.registrationPolicy.lockAndAssert(tx);
                const role = await this.registrationPolicy.roleForNewUser(tx, email);

                const newUser = await tx.user.create({
                    data: {
                        email,
                        firstName: profile.name.givenName || "",
                        lastName: profile.name.familyName || "",
                        googleId: profile.id,
                        role,
                        // New users have no legacy data, so mark as already backfilled
                        currencyBackfilledAt: new Date(),
                    },
                });

                await this.createDefaultCashAccount(tx, newUser.id);

                return newUser;
            });
        } else if (!user.googleId) {
            // Link Google account to existing user
            user = await this.prisma.user.update({
                where: { id: user.id },
                data: { googleId: profile.id },
            });
        }

        return user;
    }

    async exchangeGoogleCode(code: string, redirectUri: string, codeVerifier: string): Promise<AuthResponse> {
        if (!isGoogleAuthConfigured()) {
            throw new NotFoundException("Google sign-in is not configured");
        }
        try {
            console.log("[BACKEND] Exchanging authorization code for tokens...");
            console.log("[BACKEND] Code length:", code?.length);
            console.log("[BACKEND] Redirect URI:", redirectUri);
            console.log("[BACKEND] Code verifier length:", codeVerifier?.length);
            console.log("[BACKEND] Client ID:", process.env.GOOGLE_CLIENT_ID);

            // Exchange authorization code for tokens using PKCE
            const tokenResponse = await this.googleClient.getToken({
                code,
                redirect_uri: redirectUri,
                codeVerifier: codeVerifier,
            });

            console.log("[BACKEND] Token exchange successful, got ID token");

            if (!tokenResponse.tokens.id_token) {
                throw new UnauthorizedException("No ID token received from Google");
            }

            // Verify and extract user info from ID token
            const ticket = await this.googleClient.verifyIdToken({
                idToken: tokenResponse.tokens.id_token,
                audience: process.env.GOOGLE_CLIENT_ID,
            });

            const payload = ticket.getPayload();
            if (!payload || !payload.email) {
                throw new UnauthorizedException("Invalid Google token payload");
            }

            console.log("[BACKEND] User info extracted:", payload.email);

            // Find or create user
            let user = await this.prisma.user.findUnique({
                where: { email: payload.email },
            });

            if (!user) {
                console.log("[BACKEND] Creating new user from Google profile");
                user = await this.prisma.$transaction(async (tx) => {
                    await this.registrationPolicy.lockAndAssert(tx);
                    const role = await this.registrationPolicy.roleForNewUser(tx, payload.email);

                    const newUser = await tx.user.create({
                        data: {
                            email: payload.email,
                            firstName: payload.given_name || payload.name || payload.email,
                            lastName: payload.family_name || "",
                            googleId: payload.sub,
                            avatarUrl: payload.picture,
                            role,
                            // New users have no legacy data, so mark as already backfilled
                            currencyBackfilledAt: new Date(),
                        },
                    });

                    // Create default cash account
                    await this.createDefaultCashAccount(tx, newUser.id);

                    return newUser;
                });
            } else if (!user.googleId) {
                console.log("[BACKEND] Linking Google account to existing user");
                user = await this.prisma.user.update({
                    where: { id: user.id },
                    data: {
                        googleId: payload.sub,
                        avatarUrl: payload.picture || user.avatarUrl,
                    },
                });
            }

            console.log("[BACKEND] Generating JWT tokens");
            return this.generateTokens(user.id, user.email);
        } catch (error) {
            if (error instanceof ForbiddenException) {
                throw error;
            }
            console.error("[BACKEND] Google code exchange error:", error.message);
            console.error("[BACKEND] Full error:", error);
            throw new UnauthorizedException("Failed to authenticate with Google");
        }
    }

    async generateTokens(userId: string, email: string): Promise<AuthResponse> {
        const payload: JwtPayload = {
            sub: userId,
            email,
        };

        // Generate access token (15 minutes)
        const accessToken = this.jwtService.sign(payload, {
            secret: process.env.JWT_SECRET,
            expiresIn: "15m",
        });

        // Generate refresh token (7 days)
        const refreshToken = this.jwtService.sign(payload, {
            secret: process.env.JWT_REFRESH_SECRET,
            expiresIn: "7d",
        });

        // Store refresh token in DB
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 7);

        await this.prisma.refreshToken.create({
            data: {
                token: refreshToken,
                userId,
                expiresAt,
            },
        });

        // Get user details
        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            select: AUTH_USER_SELECT,
        });

        return {
            accessToken,
            refreshToken,
            user: toAuthUser(user!),
        };
    }
}
