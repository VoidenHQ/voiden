import { useEffect } from "react";
import { X } from "lucide-react";
import SettingsScreen from "@/core/screens/SettingsScreen";
import { useSettingsModalStore } from "@/core/stores/settingsModalStore";

export const SettingsModal = () => {
  const isOpen = useSettingsModalStore((s) => s.isOpen);
  const close = useSettingsModalStore((s) => s.close);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, close]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className="relative flex flex-col w-[min(920px,90vw)] h-[min(700px,84vh)] rounded-xl border border-border bg-bg shadow-2xl overflow-hidden"
      >
        <button
          type="button"
          onClick={close}
          aria-label="Close settings"
          className="absolute top-3 right-3 z-10 p-1.5 rounded-md text-comment hover:text-text hover:bg-active"
        >
          <X size={16} />
        </button>
        <div className="flex-1 min-h-0 overflow-hidden">
          <SettingsScreen />
        </div>
      </div>
    </div>
  );
};
