// A realistic template-data object, shaped like Zotero Relay's data adapter output.
"use strict";
const { moment } = require("../obsidian-stub");

function annotation(o) {
	return {
		key: o.key,
		type: o.type || "highlight",
		annotatedText: o.text || "",
		comment: o.comment || "",
		color: o.color,
		colorCategory: o.cat,
		page: o.page,
		pageLabel: String(o.label ?? o.page),
		date: moment(o.date),
		dateModified: moment(o.date),
		tags: (o.tags || []).map((tag) => ({ tag })),
		hashTags: (o.tags || []).map((t) => "#" + t.replace(/\s+/g, "-")).join(" "),
		desktopURI: `zotero://open-pdf/library/items/PDF00001?page=${o.page}&annotation=${o.key}`,
		webURI: `https://www.zotero.org/users/123/items/ABCD1234/attachment/PDF00001/reader?annotation=${o.key}`,
		attachment: { itemKey: "PDF00001", title: "Full Text PDF", path: "/Users/x/Zotero/storage/PDF00001/paper.pdf" },
	};
}

function makeContext(overrides = {}) {
	const annotations = [
		annotation({ key: "ANN00001", text: "Deep residual learning eases training.", color: "#ffd400", cat: "Yellow", page: 1, date: "2026-01-05T10:00:00Z", tags: ["key idea"] }),
		annotation({ key: "ANN00002", text: "Shortcut connections perform identity mapping", comment: "Compare with highway networks", color: "#ff6666", cat: "Red", page: 2, date: "2026-02-10T12:30:00Z" }),
		annotation({ key: "ANN00003", text: "152 layers", color: "#ffd400", cat: "Yellow", page: 5, label: "v", date: "2026-03-01T08:00:00Z", tags: ["results", "depth"] }),
		annotation({ key: "ANN00004", type: "image", color: "#2ea8e5", cat: "Blue", page: 6, date: "2026-03-02T09:00:00Z", comment: "Figure 4" }),
		annotation({ key: "ANN00005", type: "note", comment: "Check the ablation in section 4.", color: "#5fb236", cat: "Green", page: 7, date: "2026-03-03T09:00:00Z" }),
	];
	return {
		key: "ABCD1234",
		itemType: "conferencePaper",
		title: "Deep Residual Learning for Image Recognition",
		citekey: "he2016deep",
		creators: [
			{ firstName: "Kaiming", lastName: "He", creatorType: "author" },
			{ firstName: "Xiangyu", lastName: "Zhang", creatorType: "author" },
			{ firstName: "Shaoqing", lastName: "Ren", creatorType: "author" },
			{ name: "IEEE", creatorType: "editor" },
		],
		authors: "Kaiming He, Xiangyu Zhang, Shaoqing Ren",
		date: "2016-06",
		year: "2016",
		abstractNote: "Deeper neural networks are more difficult to train.\nWe present a residual learning framework.",
		DOI: "10.1109/CVPR.2016.90",
		url: "https://doi.org/10.1109/CVPR.2016.90",
		publicationTitle: "Proceedings of CVPR",
		proceedingsTitle: "Proceedings of CVPR",
		pages: "770-778",
		volume: "",
		issue: "",
		extra: "Citation Key: he2016deep",
		tags: [{ tag: "deep learning", type: 0 }, { tag: "computer vision", type: 1 }],
		hashTags: "#deep-learning #computer-vision",
		collections: ["Reading list", "Vision"],
		notes: [{ key: "NOTE0001", note: "<p>Read for the <strong>reading group</strong>.</p>" }],
		markdownNotes: "Read for the **reading group**.",
		attachments: [{ itemKey: "PDF00001", title: "Full Text PDF", contentType: "application/pdf", path: "/Users/x/Zotero/storage/PDF00001/paper.pdf", desktopURI: "zotero://open-pdf/library/items/PDF00001" }],
		annotations,
		bibliography: "He, K., Zhang, X., & Ren, S. (2016). Deep residual learning for image recognition. *Proceedings of CVPR*, 770–778.",
		desktopURI: "zotero://select/library/items/ABCD1234",
		webURI: "https://www.zotero.org/users/123/items/ABCD1234",
		pdfZoteroLink: "[Full Text PDF](zotero://open-pdf/library/items/PDF00001)",
		importDate: moment("2026-11-29T09:00:00Z"),
		lastImportDate: moment("2026-02-15T00:00:00Z"),
		lastExportDate: moment("2026-02-15T00:00:00Z"),
		isFirstImport: false,
		...overrides,
	};
}

module.exports = { makeContext };
