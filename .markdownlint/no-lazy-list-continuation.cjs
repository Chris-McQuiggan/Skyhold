// Custom markdownlint rule: reject "lazy" list continuation lines.
//
// In CommonMark, a non-blank line directly after a list item joins that item even when it is not
// indented. That silently turns an intended paragraph into part of the previous bullet, and
// Prettier then indents it, hiding the mistake. This rule reports such lines so a blank line (to
// end the list) or proper indentation (to continue the item) can be chosen deliberately.
"use strict";

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)\S/;
const FENCE = /^\s*(```|~~~)/;
const BLOCK_START = /^\s*(#{1,6}\s|>|\||<!--)/;

const indentOf = (line) => line.length - line.trimStart().length;

module.exports = {
	names: ["SKY001", "no-lazy-list-continuation"],
	description: "Unindented line directly after a list item joins that item",
	tags: ["lists", "skyhold"],
	parser: "none",
	function: (params, onError) => {
		let inFence = false;
		let contentIndent = null; // content column of the current list item, or null outside lists
		let previousBlank = true;

		params.lines.forEach((line, index) => {
			if (FENCE.test(line)) {
				inFence = !inFence;
				previousBlank = false;
				return;
			}
			if (inFence) return;

			if (line.trim() === "") {
				previousBlank = true;
				return;
			}

			const item = LIST_ITEM.exec(line);
			if (item) {
				contentIndent = item[1].length + item[2].length + item[3].length;
			} else if (contentIndent !== null && indentOf(line) < contentIndent) {
				if (!previousBlank && !BLOCK_START.test(line)) {
					onError({
						lineNumber: index + 1,
						detail: `Indent by ${contentIndent} to continue the item, or add a blank line before it to end the list.`,
						context: line.trim().slice(0, 60),
					});
				}
				contentIndent = null;
			}
			previousBlank = false;
		});
	},
};
