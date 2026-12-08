import * as ContextMenu from "@radix-ui/react-context-menu";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Kbd } from "@/core/components/ui/kbd";
import { getContextMenuItems } from "@/plugins";

/**
 * Actions bound to one specific tab (the "target" tab: the one whose ⋯ was
 * clicked or that was right-clicked), never implicitly to the active tab.
 */
export interface TabActions {
  close: () => void;
  duplicate: () => void;
  closeAll: () => void;
  closeOthers: () => void;
  closeToLeft: () => void;
  closeToRight: () => void;
  reload: () => void;
  canCloseOthers: boolean;
  canCloseToLeft: boolean;
  canCloseToRight: boolean;
}

const contentClass =
  "z-[110] min-w-[200px] bg-bg border border-border rounded-sm shadow-lg py-1 text-sm text-text";
const itemClass =
  "flex items-center justify-between gap-6 px-3 py-1 cursor-pointer select-none focus:outline-none " +
  "data-[highlighted]:bg-active data-[disabled]:opacity-40 data-[disabled]:cursor-default data-[disabled]:pointer-events-none";

/**
 * The single tab actions menu. Rendered by both the per-tab ⋯ button
 * (variant "dropdown") and the tab's right-click menu (variant "context"),
 * so the two can never drift apart.
 */
export const TabActionsMenuContent = ({
  variant,
  tab,
  actions,
}: {
  variant: "dropdown" | "context";
  tab: any;
  actions: TabActions;
}) => {
  // Item/Separator share the same props across both Radix menu packages.
  const Item = (variant === "context" ? ContextMenu.Item : DropdownMenu.Item) as typeof DropdownMenu.Item;
  const Separator = (variant === "context" ? ContextMenu.Separator : DropdownMenu.Separator) as typeof DropdownMenu.Separator;

  const pluginItems = getContextMenuItems("tab", tab);

  const items = (
    <>
      <Item onSelect={actions.close} className={itemClass}>
        <span>Close Tab</span>
        <Kbd keys="⌘W" size="sm" />
      </Item>
      <Item onSelect={actions.duplicate} className={itemClass}>
        <span>Duplicate Tab</span>
      </Item>
      <Separator className="my-1 h-px bg-border" />
      <Item onSelect={actions.closeAll} className={itemClass}>
        <span>Close All</span>
      </Item>
      <Item onSelect={actions.closeOthers} disabled={!actions.canCloseOthers} className={itemClass}>
        <span>Close Others</span>
      </Item>
      <Item onSelect={actions.closeToLeft} disabled={!actions.canCloseToLeft} className={itemClass}>
        <span>Close Tabs to Left</span>
      </Item>
      <Item onSelect={actions.closeToRight} disabled={!actions.canCloseToRight} className={itemClass}>
        <span>Close Tabs to Right</span>
      </Item>
      <Separator className="my-1 h-px bg-border" />
      <Item onSelect={actions.reload} className={itemClass}>
        <span>Reload Tab</span>
        <Kbd keys="⌘R" size="sm" />
      </Item>
      {pluginItems.length > 0 && <Separator className="my-1 h-px bg-border" />}
      {pluginItems.map((item) => (
        <Item key={item.id} onSelect={() => item.action(tab)} className={itemClass + " justify-start gap-2"}>
          {item.icon && <item.icon size={14} className="text-comment" />}
          <span>{item.label}</span>
        </Item>
      ))}
    </>
  );

  if (variant === "context") {
    return (
      <ContextMenu.Portal>
        <ContextMenu.Content collisionPadding={8} className={contentClass}>
          {items}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    );
  }

  return (
    <DropdownMenu.Portal>
      {/* Anchored under the ⋯ button, right-aligned; Radix flips/shifts it
          when it would overflow the viewport. */}
      <DropdownMenu.Content
        side="bottom"
        align="end"
        sideOffset={4}
        collisionPadding={8}
        className={contentClass}
        // React events bubble through portals to the tab element: keep menu
        // clicks from activating / middle-click-closing the tab underneath.
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {items}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  );
};
