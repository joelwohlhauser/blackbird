import { createFileRoute } from "@tanstack/react-router";
import { SwarmsSettingsPanel } from "../components/settings/SwarmsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/swarms")({
  component: SwarmsSettingsPanel,
});
