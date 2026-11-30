// Only pass authored UI copy; native output and saved content keep their own names.
export function assistantText(text) {
  return globalThis.FrostPersona?.displayText(text) ?? text;
}
