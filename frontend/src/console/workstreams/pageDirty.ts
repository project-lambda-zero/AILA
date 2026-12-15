const EDITABLE_SELECTOR = "input, textarea, select, [contenteditable='true'], [data-workstream-dirty]";

function fieldIsDirty(field: Element): boolean {
  if (field.getAttribute("data-workstream-dirty") === "true") return true;
  if (field instanceof HTMLInputElement) {
    if (field.disabled || field.readOnly) return false;
    if (field.type === "file") return (field.files?.length ?? 0) > 0;
    if (field.type === "checkbox" || field.type === "radio") return field.checked !== field.defaultChecked;
    if (["button", "submit", "reset", "hidden"].includes(field.type)) return false;
    return field.value !== field.defaultValue;
  }
  if (field instanceof HTMLTextAreaElement) {
    return !field.disabled && !field.readOnly && field.value !== field.defaultValue;
  }
  if (field instanceof HTMLSelectElement) {
    if (field.disabled) return false;
    return Array.from(field.options).some((option) => option.selected !== option.defaultSelected);
  }
  return false;
}

/** Agent layout control must not destroy an edited page form. Manual close
 * remains explicit user intent and does not consult this guard. */
export function pagePaneHasDirtyFields(paneId: string, root: ParentNode = document): boolean {
  const pane = Array.from(root.querySelectorAll("[data-pane-id]")).find(
    (candidate) => candidate.getAttribute("data-pane-id") === paneId,
  );
  if (!pane) return false;
  return Array.from(pane.querySelectorAll(EDITABLE_SELECTOR)).some(fieldIsDirty);
}
