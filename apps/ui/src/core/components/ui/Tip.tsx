import * as Tooltip from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";
import { useGettingStartedStore } from "@/core/onboarding/gettingStartedStore";

export const Tip = ({
  children,
  label,
  side = "top",
  align = "start",
  portal = false,
}: {
  children: ReactNode;
  label: ReactNode;
  side?: "top" | "bottom" | "right";
  align?: "start" | "center" | "end";
  /** Render outside the DOM tree: needed inside scrolling or transformed containers (popovers), which clip it */
  portal?: boolean;
}) => {
  // A tour tip is already pointing at something: hover hints would stack on top of it.
  const tourTipOpen = useGettingStartedStore((s) => s.tipStep !== null);
  const body = (
    <Tooltip.Content
      side={side}
      align={align}
      sideOffset={4}
      alignOffset={4}
      className="border bg-panel border-border px-2 py-1 text-xs z-50 text-comment rounded"
    >
      {label}
    </Tooltip.Content>
  );
  return (
    <Tooltip.Root disableHoverableContent open={tourTipOpen ? false : undefined}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      {portal ? <Tooltip.Portal>{body}</Tooltip.Portal> : body}
    </Tooltip.Root>
  );
};
