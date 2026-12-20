<script setup lang="ts">
import type { Category } from "@badger/types";
import { DEFAULT_CATEGORY_AVATAR_ICON } from "@badger/shared-data";

/**
 * The category search list for the bottom sheet and the md+ popover: wires the selectable categories and the
 * "+ Create" row into the generic `SharedSearchPicker`. The host owns the chrome and decides what a pick does.
 */
interface Props {
    /** The currently-selected category, marked in the list. */
    selectedId?: string | null;
    /** Hide this category from the options. */
    excludeId?: string;
    /** Keep this category visible even when it would otherwise be a hidden system category. */
    keepId?: string;
    /** Offer a synthetic "+ Create '<filter text>'" row. */
    creatable?: boolean;
    clearable?: boolean;
    autofocus?: boolean;
    variant?: "sheet" | "popover";
}

const props = withDefaults(defineProps<Props>(), {
    selectedId: null,
    excludeId: undefined,
    keepId: undefined,
    creatable: false,
    clearable: false,
    autofocus: false,
    variant: "sheet",
});

const emit = defineEmits<{
    select: [id: string];
    create: [name: string];
    clear: [];
    close: [];
}>();

const query = ref("");

const { options } = useSelectableCategories(
    () => props.excludeId,
    () => props.keepId,
);

// All categories (including hidden system ones) for the exact-match check.
const { data: allCategories } = useGetCategoriesQuery();

const createName = computed(() =>
    props.creatable
        ? createOptionName(
              query.value,
              ((allCategories.value ?? []) as Category[]).map((c) => c.name),
          )
        : null,
);
</script>

<template>
    <SharedSearchPicker
        v-model:query="query"
        :options="options"
        :selected-id="selectedId"
        title="Category"
        placeholder="Search categories"
        search-label="Search categories"
        list-label="Categories"
        empty-text="No category matches."
        :create-name="createName"
        :clearable="clearable"
        :autofocus="autofocus"
        :variant="variant"
        @select="emit('select', $event)"
        @create="emit('create', $event)"
        @clear="emit('clear')"
        @close="emit('close')"
    >
        <template #option="{ option }">
            <div class="flex items-center gap-2">
                <SharedEntityAvatar
                    size="xs"
                    :icon="option.icon"
                    :color="option.color"
                    :fallback="DEFAULT_CATEGORY_AVATAR_ICON"
                />
                <span>{{ option.name }}</span>
            </div>
        </template>
    </SharedSearchPicker>
</template>
