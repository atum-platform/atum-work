import { T, useMessages } from "gt-react";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import { MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator } from "../ui/menu";
import {
  isDefaultThreadDetailsOrder,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  RESET_THREAD_DETAILS_ITEMS,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";
import { isDefaultThreadDetailsVisibilityForItems } from "../../atum/workThreadDetails";

/** Menu body that shows and hides thread details items. The card's context menu and Settings share it. */
export function ThreadDetailsItemsMenuItems({
  items = THREAD_DETAILS_ITEMS,
}: {
  items?: ReadonlyArray<(typeof THREAD_DETAILS_ITEMS)[number]>;
} = {}) {
  const visibility = useClientSettings(resolveThreadDetailsVisibility);
  const order = useClientSettings(resolveThreadDetailsOrder);
  const m = useMessages();
  const resetItems = () => {
    if (items === THREAD_DETAILS_ITEMS) {
      updateClientSettings(RESET_THREAD_DETAILS_ITEMS);
      return;
    }
    const current = getClientSettings();
    const clearsUsageFlag = items.some((item) => item.id === "usage" || item.id === "context");
    const nextSettings = clearsUsageFlag
      ? { ...current, threadDetailsUsageEnabled: false }
      : current;
    const threadDetailsItems = items.reduce(
      (next, item) =>
        setThreadDetailsItem(
          { ...nextSettings, threadDetailsItems: next },
          item,
          item.defaultVisible,
        ),
      current.threadDetailsItems,
    );
    updateClientSettings({
      threadDetailsItems,
      ...(clearsUsageFlag ? { threadDetailsUsageEnabled: false } : {}),
    });
  };
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>
          <T>Show in thread details</T>
        </MenuGroupLabel>
        {items.map((item) => (
          <MenuCheckboxItem
            key={item.id}
            checked={visibility[item.id]}
            onCheckedChange={(checked) =>
              updateClientSettings({
                threadDetailsItems: setThreadDetailsItem(getClientSettings(), item, checked),
              })
            }
          >
            {m(item.label)}
          </MenuCheckboxItem>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuItem
        disabled={
          isDefaultThreadDetailsVisibilityForItems(visibility, items) &&
          (items !== THREAD_DETAILS_ITEMS || isDefaultThreadDetailsOrder(order))
        }
        onClick={resetItems}
      >
        <T>Reset to default</T>
      </MenuItem>
    </>
  );
}
