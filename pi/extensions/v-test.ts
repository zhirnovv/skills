import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("v-test", {
		description: "Check that Pi loaded the v plugin",
		handler: async (_args, ctx) => {
			ctx.ui.notify("Pi loaded the v plugin.", "info");
		},
	});
}
