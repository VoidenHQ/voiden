/** The same switch the settings screen draws. */
export const Toggle = ({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) => (
  <button
    type="button"
    onClick={() => onChange(!checked)}
    className="relative h-5 w-9 rounded-full transition"
    style={{ backgroundColor: checked ? "var(--icon-primary)" : "rgb(107 114 128)" }}
    aria-pressed={checked}
  >
    <span
      className={`absolute top-0.5 h-4 w-4 rounded-full bg-editor shadow transform transition ${
        checked ? "translate-x-0" : "translate-x-[-1rem]"
      }`}
    />
  </button>
);
