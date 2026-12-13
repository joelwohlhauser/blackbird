import type { IsoDateTime } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDateTimeTimestamp, formatMessageTimestamp } from "~/timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function SwarmMessageTime({ createdAt }: { readonly createdAt: IsoDateTime }) {
  const m = useMessages();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            className="ml-auto shrink-0 text-right text-2xs whitespace-nowrap text-muted-foreground tabular-nums"
            dateTime={createdAt}
          />
        }
      >
        {formatMessageTimestamp(createdAt, format, nowMs, m)}
      </TooltipTrigger>
      <TooltipPopup>{formatDateTimeTimestamp(createdAt, format)}</TooltipPopup>
    </Tooltip>
  );
}
