// Real Nunjucks, configured like Zotero Relay, used as the test oracle for golden fixtures.
"use strict";
const nunjucks = require("nunjucks");
const relay = require("../build/main.js");

/** Wraps a Relay filter so Nunjucks can call it with the same arguments. */
function bridge(name) {
	return function (input, ...args) {
		let kwargs = {};
		const last = args[args.length - 1];
		if (last && typeof last === "object" && last.__keywords) {
			kwargs = { ...last };
			delete kwargs.__keywords;
			args = args.slice(0, -1);
		}
		return relay.FILTERS[name].call(null, input, args, kwargs, 0);
	};
}

class PersistExtension {
	constructor(state) {
		this.tags = ["persist"];
		this.state = state;
	}
	parse(parser, nodes) {
		const tok = parser.nextToken();
		const args = parser.parseSignature(null, true);
		parser.advanceAfterBlockEnd(tok.value);
		const body = parser.parseUntilBlocks("endpersist");
		parser.advanceAfterBlockEnd();
		return new nodes.CallExtension(this, "run", args, [body]);
	}
	run(_context, id, body) {
		const name = String(id).trim();
		const inner = relay.mergePersist(this.state.existing.get(name), body());
		return new nunjucks.runtime.SafeString(`%% begin ${name} %%${inner}%% end ${name} %%`);
	}
}

function makeOracle(files, persistState) {
	const loader = {
		getSource(name) {
			if (!(name in files)) throw new Error(`template not found: ${name}`);
			return { src: files[name], path: name, noCache: true };
		},
	};
	const env = new nunjucks.Environment(loader, { autoescape: false });
	for (const name of ["filterby", "format", "setAttribute", "map"]) env.addFilter(name, bridge(name));
	env.addExtension("persist", new PersistExtension(persistState || { existing: new Map(), used: new Set() }));
	return env;
}

module.exports = { makeOracle };
