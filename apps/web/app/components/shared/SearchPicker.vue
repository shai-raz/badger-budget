<script setup lang="ts" generic="T extends { id: string; name: string }">
import type { ComponentPublicInstance } from "vue";
import { useBlurOnKeyboardHide } from "~/composables/useBlurOnKeyboardHide";
import { filterByName, moveHighlight, searchPickerRows, type SearchPickerRow } from "~/utils/searchPicker";

/**
 * The searchable option list shared by the mobile bottom sheet and the md+ popover. Content only: the host
 * (Popover, Drawer) owns the chrome, so this renders no overlay of its own.
 */
const props = withDefaults(
    defineProps<{
        options: T[];
        selectedId?: string | null;
        /** Header text. The header row renders only when `title` or `clearable` is set. */
        title?: string;
        placeholder?: string;
        /** Accessible name for the search input. */
        searchLabel: string;
        /** Accessible name for the listbox. */
        listLabel: string;
        emptyText: string;
        /** When set, a "Create" row goes last and picking it emits `create` with this name. */
        createName?: string | null;
        /** Shows the Clear button; the consumer decides whether a value is set. */
        clearable?: boolean;
        clearLabel?: string;
        autofocus?: boolean;
        variant?: "sheet" | "popover";
    }>(),
    {
        selectedId: null,
        title: undefined,
        placeholder: undefined,
        createName: null,
        clearable: false,
        clearLabel: "Clear",
        autofocus: false,
        variant: "sheet",
    },
);

const emit = defineEmits<{
    select: [id: string];
    create: [name: string];
    clear: [];
    close: [];
}>();

const query = defineModel<string>("query", { default: "" });

const listId = useId();
const inputRef = ref<ComponentPublicInstance | null>(null);
const highlight = ref(0);

const rows = computed(() => searchPickerRows(filterByName(props.options, query.value), props.createName ?? null));

// The highlight can outlive a shrinking list when options change, so it is clamped to the rows on hand.
const activeIndex = computed(() => Math.min(highlight.value, rows.value.length - 1));
const activeId = computed(() => (activeIndex.value >= 0 ? `${listId}-${activeIndex.value}` : undefined));

watch(query, () => {
    highlight.value = 0;
});

useBlurOnKeyboardHide(() => inputRef.value?.$el as HTMLElement | undefined);

function pick(row: SearchPickerRow<T>) {
    if (row.kind === "create") emit("create", row.name);
    else emit("select", row.option.id);
}

function moveBy(delta: 1 | -1) {
    highlight.value = moveHighlight(activeIndex.value, delta, rows.value.length);
    nextTick(() => {
        document.getElementById(`${listId}-${highlight.value}`)?.scrollIntoView?.({ block: "nearest" });
    });
}

function onKeydown(event: KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        moveBy(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
        event.preventDefault();
        const row = rows.value[activeIndex.value];
        if (row) pick(row);
    } else if (event.key === "Escape") {
        emit("close");
    }
}

function focus() {
    (inputRef.value?.$el as HTMLElement | undefined)?.focus();
}

defineExpose({ focus });
</script>

<template>
    <div
        class="flex min-h-0 flex-col"
        :class="{ 'flex-1': variant === 'sheet' }"
    >
        <div
            v-if="title || clearable"
            class="flex items-center justify-between gap-3 px-4 pt-3"
        >
            <span
                v-if="title"
                class="text-base font-semibold text-surface-900 dark:text-surface-0"
                >{{ title }}</span
            >
            <Button
                v-if="clearable"
                link
                size="small"
                :label="clearLabel"
                @click="emit('clear')"
            />
        </div>

        <div class="px-4 py-3">
            <IconField>
                <InputIcon class="pi pi-search" />
                <InputText
                    ref="inputRef"
                    v-model="query"
                    class="w-full"
                    autocomplete="off"
                    :placeholder="placeholder"
                    :aria-label="searchLabel"
                    role="combobox"
                    aria-expanded="true"
                    aria-autocomplete="list"
                    :aria-controls="listId"
                    :aria-activedescendant="activeId"
                    :autofocus="autofocus || undefined"
                    @keydown="onKeydown"
                />
            </IconField>
        </div>

        <ul
            :id="listId"
            role="listbox"
            :aria-label="listLabel"
            class="overflow-y-auto"
            :class="variant === 'sheet' ? 'min-h-0 flex-1' : 'max-h-[296px]'"
        >
            <li
                v-for="(row, i) in rows"
                :id="`${listId}-${i}`"
                :key="row.kind === 'option' ? row.option.id : '__create__'"
                role="option"
                :aria-selected="row.kind === 'option' && row.option.id === selectedId"
                class="flex cursor-pointer items-center gap-3 px-4 py-3"
                :class="[
                    i === activeIndex ? 'bg-surface-100 dark:bg-surface-800' : '',
                    row.kind === 'create' ? 'border-t border-surface-200 dark:border-surface-700' : '',
                ]"
                @mousedown.prevent
                @click="pick(row)"
                @mousemove="highlight = i"
            >
                <template v-if="row.kind === 'option'">
                    <span class="min-w-0 flex-1">
                        <slot
                            name="option"
                            :option="row.option"
                            >{{ row.option.name }}</slot
                        >
                    </span>
                    <i
                        v-if="row.option.id === selectedId"
                        class="pi pi-check text-primary"
                        aria-hidden="true"
                    />
                </template>
                <template v-else>
                    <i
                        class="pi pi-plus text-muted-color"
                        aria-hidden="true"
                    />
                    <span>Create '{{ row.name }}'</span>
                </template>
            </li>
            <li
                v-if="rows.length === 0"
                role="presentation"
                class="px-4 py-3 text-sm text-muted-color"
            >
                {{ emptyText }}
            </li>
        </ul>

        <div
            v-if="variant === 'popover'"
            class="border-t border-surface-200 px-4 py-2 text-xs text-muted-color dark:border-surface-700"
        >
            ↑↓ to move · Enter to pick · Esc to close
        </div>
    </div>
</template>
