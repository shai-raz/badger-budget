<script setup lang="ts">
import { DEFAULT_CATEGORY_AVATAR_ICON, type AvatarIconName } from "@badger/shared-data";

/**
 * The below-md category field: a button that opens the category list in a bottom sheet. It takes the same
 * `modelValue` / `pendingName` pair as `CategorySelect`, so the two swap by breakpoint.
 */
defineOptions({ inheritAttrs: false });

interface Props {
    /** Hide this category from the options (e.g. the one being deleted). */
    excludeId?: string;
    /** Keep this category visible even when it would otherwise be a hidden system category. */
    keepId?: string;
    placeholder?: string;
    /** Offer a synthetic "+ Create '<filter text>'" row; picking it sets `pendingName`. */
    creatable?: boolean;
    /** Avatar colour for the pending category in the trigger. */
    pendingColor?: string;
    /** Avatar icon for the pending category in the trigger. */
    pendingIcon?: AvatarIconName;
    loading?: boolean;
    inputId?: string;
    /** Offer a Clear action in the sheet while a value (or a pending name) is set. */
    showClear?: boolean;
    disabled?: boolean;
    invalid?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
    excludeId: undefined,
    keepId: undefined,
    placeholder: "Select a category",
    creatable: false,
    pendingColor: undefined,
    pendingIcon: undefined,
    loading: false,
    inputId: undefined,
    showClear: false,
    disabled: false,
    invalid: false,
});

const modelValue = defineModel<string | null>();
const pendingName = defineModel<string | null>("pendingName", { default: null });
const emit = defineEmits<{ blur: [] }>();

const { options } = useSelectableCategories(
    () => props.excludeId,
    () => props.keepId,
);

const selectedCategory = computed(() => options.value.find((c) => c.id === modelValue.value));

const sheetOpen = ref(false);
const triggerEl = ref<HTMLButtonElement | null>(null);

// Picking an existing category or clearing discards the pending one.
function onSelect(id: string) {
    pendingName.value = null;
    modelValue.value = id;
    sheetOpen.value = false;
}

function onCreate(name: string) {
    pendingName.value = name;
    modelValue.value = null;
    sheetOpen.value = false;
}

function onClear() {
    pendingName.value = null;
    modelValue.value = null;
    sheetOpen.value = false;
}

// Hand focus back to the trigger once the sheet closes, and report the blur so a form can mark the field touched.
watch(sheetOpen, (open, wasOpen) => {
    if (wasOpen && !open) {
        nextTick(() => {
            triggerEl.value?.focus();
            emit("blur");
        });
    }
});
</script>

<template>
    <button
        :id="inputId ?? ($attrs.id as string | undefined)"
        ref="triggerEl"
        type="button"
        v-bind="$attrs"
        :disabled="disabled"
        aria-haspopup="dialog"
        :aria-expanded="sheetOpen"
        :aria-invalid="invalid || undefined"
        :aria-busy="loading || undefined"
        class="flex h-10 w-full min-w-0 items-center gap-2 rounded-md border bg-surface-0 px-3 text-left dark:bg-surface-950 disabled:cursor-default disabled:opacity-60"
        :class="invalid ? 'border-red-400 dark:border-red-300' : 'border-surface-300 dark:border-surface-700'"
        @click="sheetOpen = true"
    >
        <div
            v-if="pendingName"
            class="flex min-w-0 items-center gap-2"
        >
            <SharedEntityAvatar
                size="xs"
                :icon="pendingIcon"
                :color="pendingColor"
                :fallback="DEFAULT_CATEGORY_AVATAR_ICON"
            />
            <span class="min-w-0 truncate">{{ pendingName }}</span>
            <Tag
                value="New"
                severity="secondary"
                class="!text-xs"
            />
        </div>
        <div
            v-else-if="selectedCategory"
            class="flex min-w-0 items-center gap-2"
        >
            <SharedEntityAvatar
                size="xs"
                :icon="selectedCategory.icon"
                :color="selectedCategory.color"
                :fallback="DEFAULT_CATEGORY_AVATAR_ICON"
            />
            <span class="min-w-0 truncate">{{ selectedCategory.name }}</span>
        </div>
        <span
            v-else
            class="min-w-0 truncate text-muted-color"
            >{{ placeholder }}</span
        >
        <i
            class="pi pi-chevron-down ms-auto text-muted-color"
            aria-hidden="true"
        ></i>
    </button>

    <SharedBottomSheet
        v-model:visible="sheetOpen"
        title="Category"
        hide-title
        keyboard-aware
        flush
    >
        <CategoriesCategoryPicker
            :selected-id="pendingName ? null : modelValue"
            :exclude-id="excludeId"
            :keep-id="keepId"
            :creatable="creatable"
            :clearable="showClear && (!!modelValue || !!pendingName)"
            variant="sheet"
            @select="onSelect"
            @create="onCreate"
            @clear="onClear"
            @close="sheetOpen = false"
        />
    </SharedBottomSheet>
</template>
