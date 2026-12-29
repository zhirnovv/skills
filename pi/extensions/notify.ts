import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

function excerpt(text: string): string {
	// Never let model output terminate the OSC or inject terminal commands.
	const plain = text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/^\s*(?:#+|[-*+]|>)\s+/, "")
		.replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim();
	const first = sentences.segment(plain).containing(0)?.segment.trim();
	if (!first) return "Done";

	const chars = Array.from(graphemes.segment(first), part => part.segment);
	if (chars.length <= 100) return first;
	const prefix = chars.slice(0, 98).join("");
	const whole = /\s/.test(chars[98]) ? prefix : prefix.replace(/\S+$/, "");
	return (whole.trimEnd() || prefix) + " ›";
}

export default function (pi: ExtensionAPI) {
	let reply = "";
	pi.on("agent_end", (event) => {
		const last = event.messages.at(-1);
		reply = last?.role === "assistant"
			? last.content.filter(part => part.type === "text").map(part => part.text).join(" ")
			: "";
	});

	pi.on("agent_settled", (event, ctx) => {
		const text = reply;
		reply = "";
		if (ctx.mode !== "tui" || event.aborted || !process.stdout.isTTY) return;
		// OSC 777: let the local terminal deliver the desktop notification.
		process.stdout.write(`\x1b]777;notify;Pi;${excerpt(text)}\x07`);
	});
}
