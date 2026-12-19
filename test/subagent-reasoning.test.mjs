/**
 * v1.20 — the independent subagent default reasoning chain.
 *
 * Covers the preset document (defaults, validation, back-fill), the pure delegation resolver
 * (`resolveSubagentReasoning`), and the `startActivation` hook installation (HMR, unload, failures).
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";

import { callApi, collect, collectStrings, createInstance, findAllByType, flush, loadClient, loadHost, makeHostContext, makeLlmDouble, mountClient, renderComponent } from "./support/harness.mjs";

const host = await loadHost("subagent-reasoning-host");
const client = loadClient();

const tempDirs = [];
beforeEach(async () => {
	const dir = await mkdtemp(join(tmpdir(), "dsh-model-tweaks-subagent-"));
	tempDirs.push(dir);
	process.env.DSH_HOME = dir;
});
afterEach(async () => {
	const dir = tempDirs.pop();
	if (dir !== undefined) await rm(dir, { recursive: true, force: true });
	await flush(5);
});
after(async () => {
	for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
});

const presetsFile = () => join(process.env.DSH_HOME, "dsh-model-tweaks", "presets.json");
const writePresetsFile = async (overrides = {}) => {
	await mkdir(join(process.env.DSH_HOME, "dsh-model-tweaks"), { recursive: true });
	await writeFile(presetsFile(), JSON.stringify({ ...host.DEFAULT_PRESETS, ...overrides }), "utf8");
};

/** The smallest complete document the presets API accepts. */
const DOCUMENT = (overrides = {}) => ({
	version: 1,
	contextWindows: [8192],
	maxOutputs: [4096],
	reasoningLevels: ["off", "low", "medium", "high"],
	reasoningPresets: [],
	...overrides
});

const mountHost = (services = {}) => {
	const made = makeHostContext(services);
	host.apply(made.ctx);
	return made;
};

// -- preset document ----------------------------------------------------------
describe("subagent reasoning chain: preset document (v1.20)", () => {
	it("ships an independent chain whose default matches the main chain, plus its own switch", () => {
		assert.deepStrictEqual(host.DEFAULT_PRESETS.subagentReasoningChain, ["high", "medium", "low"]);
		assert.deepStrictEqual(host.DEFAULT_PRESETS.subagentReasoningChain, host.DEFAULT_PRESETS.reasoningChain);
		assert.notEqual(host.DEFAULT_PRESETS.subagentReasoningChain, host.DEFAULT_PRESETS.reasoningChain, "the two chains must be separate arrays");
		assert.equal(host.DEFAULT_PRESETS.useSubagentReasoningChain, true, "the subagent chain switch is on by default");
		assert.deepStrictEqual(client.DEFAULT_PRESETS.subagentReasoningChain, host.DEFAULT_PRESETS.subagentReasoningChain);
		assert.equal(client.DEFAULT_PRESETS.useSubagentReasoningChain, host.DEFAULT_PRESETS.useSubagentReasoningChain);
	});

	it("persists the subagent chain and switch independently of the main chain", async () => {
		const { routes } = mountHost();
		const response = await callApi(routes, "presets", {
			action: "save",
			payload: DOCUMENT({
				reasoningChain: ["low"],
				rememberEffort: false,
				useReasoningChain: false,
				subagentReasoningChain: ["medium", "high", "high", "low"],
				useSubagentReasoningChain: false
			})
		});
		assert.equal(response.status, 200);
		const saved = response.body.value.presets;
		assert.deepStrictEqual(saved.reasoningChain, ["low"], "the main chain keeps its own value");
		assert.equal(saved.rememberEffort, false);
		assert.equal(saved.useReasoningChain, false);
		assert.deepStrictEqual(saved.subagentReasoningChain, ["medium", "high", "low"], "duplicates collapse in first-occurrence order");
		assert.equal(saved.useSubagentReasoningChain, false, "the subagent switch is stored on its own");
		const onDisk = JSON.parse(await readFile(presetsFile(), "utf8"));
		assert.deepStrictEqual(onDisk, saved);
	});

	it("accepts an explicit empty subagent chain and omits the switch as on", async () => {
		const { routes } = mountHost();
		const response = await callApi(routes, "presets", {
			action: "save",
			payload: DOCUMENT({ subagentReasoningChain: [] })
		});
		assert.equal(response.status, 200);
		assert.deepStrictEqual(response.body.value.presets.subagentReasoningChain, []);
		assert.equal(response.body.value.presets.useSubagentReasoningChain, true);
	});

	it("rejects malformed subagent chain fields with 400 naming the field", async () => {
		const { routes } = mountHost();
		const cases = [
			[{ subagentReasoningChain: ["high", "none"] }, /none/],
			[{ subagentReasoningChain: "high" }, /subagentReasoningChain/],
			[{ subagentReasoningChain: ["high", ""] }, /subagentReasoningChain/],
			[{ useSubagentReasoningChain: "yes" }, /useSubagentReasoningChain/]
		];
		for (const [overrides, pattern] of cases) {
			const response = await callApi(routes, "presets", { action: "save", payload: DOCUMENT(overrides) });
			assert.equal(response.status, 400, JSON.stringify(overrides));
			assert.equal(response.body.error.code, "bad-request");
			assert.match(response.body.error.message, pattern);
			assert.equal(existsSync(presetsFile()), false, "a rejected save must not write the file");
		}
	});

	it("back-fills an older file with its own built-in chain narrowed to the declared levels", async () => {
		await mkdir(join(process.env.DSH_HOME, "dsh-model-tweaks"), { recursive: true });
		await writeFile(presetsFile(), JSON.stringify({
			version: 1,
			contextWindows: [8192],
			maxOutputs: [4096],
			reasoningLevels: ["max", "off", "low"],
			reasoningPresets: [],
			reasoningChain: ["max"],
			rememberEffort: false,
			useReasoningChain: false
		}), "utf8");
		const { routes } = mountHost();
		const { body } = await callApi(routes, "get", {});
		assert.deepStrictEqual(body.value.presets.reasoningChain, ["max"], "the stored main chain is untouched");
		assert.deepStrictEqual(body.value.presets.subagentReasoningChain, ["low"], "the subagent default comes from its own built-in chain, not the main chain");
		assert.equal(body.value.presets.useSubagentReasoningChain, true, "the subagent switch defaults on for an old file");
	});

	it("resetDefaults restores both new fields", async () => {
		await writePresetsFile({ subagentReasoningChain: ["low"], useSubagentReasoningChain: false });
		const { routes } = mountHost();
		const response = await callApi(routes, "presets", { action: "resetDefaults", payload: {} });
		assert.equal(response.status, 200);
		assert.deepStrictEqual(response.body.value.presets.subagentReasoningChain, ["high", "medium", "low"]);
		assert.equal(response.body.value.presets.useSubagentReasoningChain, true);
	});
});

// -- runtime resolver / hook --------------------------------------------------
const PARENT_SELECTION = { provider: "ollama", model: "parent-model", reasoningEffort: "high" };
const PARENT = { model: { current: () => PARENT_SELECTION } };
const INFO = {
	"ollama:parent-model": { provider: "ollama", id: "parent-model", name: "parent-model", reasoning: { efforts: [{ id: "off" }, { id: "low" }, { id: "high" }, { id: "max" }], defaultEffort: "off" } },
	"ollama:child-model": { provider: "ollama", id: "child-model", name: "child-model", reasoning: { efforts: [{ id: "off" }, { id: "low" }, { id: "high" }, { id: "max" }], defaultEffort: "off" } },
	"openrouter:child-model": { provider: "openrouter", id: "child-model", name: "child-model", reasoning: { efforts: [{ id: "low" }, { id: "medium" }], defaultEffort: "low" } },
	"small:only-low": { provider: "small", id: "only-low", name: "only-low", reasoning: { efforts: [{ id: "low" }], defaultEffort: "low" } },
	"plain:no-reasoning": { provider: "plain", id: "no-reasoning", name: "no-reasoning" }
};

const makeSubagentsDouble = () => {
	const calls = [];
	const providers = new Map([
		["spawn", { name: "spawn", capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true }, inheritsParentContext: false, continuable: true }],
		["fork", { name: "fork", capabilities: { agentOptions: true, agentPreset: false, outputSchema: true, depthLimit: true }, inheritsParentContext: true, continuable: true }],
		["acp", { name: "acp", capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false }, inheritsParentContext: false }]
	]);
	const original = async function startActivation(spec) {
		calls.push({ spec, self: this });
		return { childId: "child-1", name: "agent-1" };
	};
	const service = {
		calls,
		getProvider(name) { return providers.get(name); },
		startActivation: original
	};
	return { service, calls, original };
};

const makeSpec = (overrides = {}) => ({
	provider: "spawn",
	label: "test task",
	prompt: [{ type: "text", text: "do the task" }],
	parent: PARENT,
	signal: new AbortController().signal,
	delivery: "parent",
	...overrides
});

const runtime = async ({ presets, llm, subagents } = {}) => {
	if (presets !== undefined) await writePresetsFile(presets);
	const llmDouble = llm ?? makeLlmDouble({ info: INFO });
	const sub = subagents ?? makeSubagentsDouble();
	const made = makeHostContext({ subagents: sub.service, llm: llmDouble.service });
	host.apply(made.ctx);
	return { ...made, llm: llmDouble, sub };
};

const callsOf = (llm) => llm.calls.filter((call) => call.method === "resolveModelInfo");

describe("subagent reasoning chain: delegation runtime (v1.20)", () => {
	it("fills a missing effort with the first subagent-chain level the child's model supports", async () => {
		const { sub, llm } = await runtime();
		const spec = makeSpec({ agentOptions: { provider: "ollama", model: "child-model", reasoningEffort: undefined } });
		const result = await sub.service.startActivation(spec);
		assert.equal(result.name, "agent-1", "the original return value passes through");
		assert.equal(sub.calls.length, 1);
		assert.equal(sub.calls[0].self, sub.service, "the original method keeps its receiver");
		assert.equal(sub.calls[0].spec.agentOptions.reasoningEffort, "high", "the built-in subagent chain leads with high");
		assert.deepStrictEqual(sub.calls[0].spec.agentOptions.provider, "ollama");
		assert.deepStrictEqual(callsOf(llm).map((call) => [call.provider, call.model]), [["ollama", "child-model"]]);
	});

	it("leaves an inherited effort alone while the child keeps the parent's route", async () => {
		const { sub, llm } = await runtime();
		for (const agentOptions of [undefined, { provider: "ollama", model: "parent-model" }, { provider: "ollama", model: "parent-model", maxTokens: 4096 }]) {
			const spec = makeSpec(agentOptions === undefined ? {} : { agentOptions });
			await sub.service.startActivation(spec);
			assert.equal(sub.calls.at(-1).spec, spec, "an inherited effort is not a missing effort: the spec must be untouched");
		}
		assert.equal(callsOf(llm).length, 0, "no model lookup is needed when the effort is inherited");
	});

	it("does not force the parent's level onto a different route: it picks from the child's own supported levels", async () => {
		const { sub, llm } = await runtime();
		const spec = makeSpec({ agentOptions: { provider: "openrouter", model: "child-model" } });
		await sub.service.startActivation(spec);
		const sent = sub.calls[0].spec;
		assert.equal(sent.agentOptions.reasoningEffort, "medium", "high is unsupported on openrouter/child-model (low, medium): the chain falls through to medium");
		assert.equal(sent.agentOptions.provider, "openrouter");
		assert.equal(sent.agentOptions.model, "child-model");
		assert.deepStrictEqual(callsOf(llm).map((call) => [call.provider, call.model]), [["openrouter", "child-model"]], "the lookup uses the child's route, never the parent's");
	});

	it("never takes over an explicitly specified effort, even one the child's model does not support", async () => {
		const { sub, llm } = await runtime();
		const spec = makeSpec({ agentOptions: { provider: "openrouter", model: "child-model", reasoningEffort: "high" } });
		await sub.service.startActivation(spec);
		assert.equal(sub.calls[0].spec, spec, "explicit reasoning_effort is passed through untouched");
		assert.equal(callsOf(llm).length, 0);
	});

	it("takes over when the request carries reasoningEffort: undefined even on the same route", async () => {
		const { sub } = await runtime();
		const spec = makeSpec({ agentOptions: { provider: "ollama", model: "parent-model", reasoningEffort: undefined } });
		await sub.service.startActivation(spec);
		assert.equal(sub.calls[0].spec.agentOptions.reasoningEffort, "high", "a cleared effort is missing even though the parent has high");
	});

	it("fills an absent effort when the parent has none either", async () => {
		const { sub } = await runtime();
		const bareParent = { model: { current: () => ({ provider: "ollama", model: "parent-model" }) } };
		const spec = makeSpec({ parent: bareParent });
		await sub.service.startActivation(spec);
		assert.equal(sub.calls[0].spec.agentOptions.reasoningEffort, "high");
	});

	it("walks the configured subagent chain, not the main-agent chain, and falls through unsupported levels", async () => {
		const { sub } = await runtime({ presets: { reasoningChain: ["low"], subagentReasoningChain: ["max", "medium", "low"], useSubagentReasoningChain: true } });
		const spec = makeSpec({ agentOptions: { provider: "openrouter", model: "child-model", reasoningEffort: undefined } });
		await sub.service.startActivation(spec);
		assert.equal(sub.calls[0].spec.agentOptions.reasoningEffort, "medium", "max is unsupported, medium is the first supported subagent-chain level; the main chain's low is irrelevant");
	});

	it("leaves the spec untouched when nothing in the chain is supported, the model cannot reason, or the chain is empty", async () => {
		let { sub, llm } = await runtime({ presets: { subagentReasoningChain: ["high", "medium"] } });
		let spec = makeSpec({ agentOptions: { provider: "small", model: "only-low", reasoningEffort: undefined } });
		await sub.service.startActivation(spec);
		assert.equal(sub.calls.at(-1).spec, spec, "only low is supported; high/medium are skipped and the Default tail leaves DSH alone");
		assert.deepStrictEqual(callsOf(llm).map((call) => [call.provider, call.model]), [["small", "only-low"]]);

		({ sub, llm } = await runtime());
		spec = makeSpec({ agentOptions: { provider: "plain", model: "no-reasoning", reasoningEffort: undefined } });
		await sub.service.startActivation(spec);
		assert.equal(sub.calls.at(-1).spec, spec, "a model without reasoning metadata keeps DSH's default");

		({ sub, llm } = await runtime({ presets: { subagentReasoningChain: [] } }));
		spec = makeSpec({ agentOptions: { provider: "ollama", model: "child-model", reasoningEffort: undefined } });
		await sub.service.startActivation(spec);
		assert.equal(sub.calls.at(-1).spec, spec, "an empty chain leaves every missing effort to DSH");
		assert.equal(callsOf(llm).length, 0);
	});

	it("does nothing when the subagent chain switch is off", async () => {
		const { sub, llm } = await runtime({ presets: { useSubagentReasoningChain: false } });
		const spec = makeSpec({ agentOptions: { provider: "ollama", model: "child-model", reasoningEffort: undefined } });
		await sub.service.startActivation(spec);
		assert.equal(sub.calls[0].spec, spec);
		assert.equal(callsOf(llm).length, 0, "the switched-off hook does not even look up the model");
	});

	it("skips backends without agentOptions capability and unknown providers", async () => {
		const { sub, llm } = await runtime();
		for (const provider of ["acp", "missing-backend"]) {
			const spec = makeSpec({ provider, agentOptions: { provider: "ollama", model: "child-model", reasoningEffort: undefined } });
			await sub.service.startActivation(spec);
			assert.equal(sub.calls.at(-1).spec, spec, provider + " must be left to DSH");
			assert.equal(sub.calls.at(-1).spec.agentOptions.reasoningEffort, undefined);
		}
		assert.equal(callsOf(llm).length, 0);
	});

	it("lets the original call proceed unchanged when the model lookup fails or the llm service is absent", async () => {
		const throwing = makeLlmDouble({ info: () => { throw new Error("directory offline"); } });
		let { sub } = await runtime({ llm: throwing });
		let spec = makeSpec({ agentOptions: { provider: "ollama", model: "child-model", reasoningEffort: undefined } });
		await sub.service.startActivation(spec);
		assert.equal(sub.calls[0].spec, spec, "a failed resolveModelInfo must not block the delegation");

		const bare = makeSubagentsDouble();
		const made = makeHostContext({ subagents: bare.service });
		host.apply(made.ctx);
		spec = makeSpec({ agentOptions: { provider: "ollama", model: "child-model", reasoningEffort: undefined } });
		await bare.service.startActivation(spec);
		assert.equal(bare.calls[0].spec, spec, "without an llm service the spec passes through");
	});

	it("propagates the original method's rejection", async () => {
		const made = makeHostContext({});
		const service = { getProvider: () => ({ capabilities: { agentOptions: true } }), async startActivation() { throw new Error("capacity exhausted"); } };
		assert.equal(host.installSubagentReasoningChain(made.ctx, service), true);
		await assert.rejects(service.startActivation(makeSpec()), /capacity exhausted/);
	});

	it("installs itself through apply, replaces on a reload without stacking, and restores on unload", async () => {
		const sub = makeSubagentsDouble();
		const llm = makeLlmDouble({ info: INFO });
		const original = sub.service.startActivation;
		const first = makeHostContext({ subagents: sub.service, llm: llm.service });
		host.apply(first.ctx);
		assert.notEqual(sub.service.startActivation, original, "apply wraps the subagent runtime");
		const second = makeHostContext({ llm: llm.service });
		assert.equal(host.installSubagentReasoningChain(second.ctx, sub.service), true);
		assert.equal(host.installSubagentReasoningChain(second.ctx, { startActivation: "nope" }), false, "an unusable service is refused");
		assert.equal(host.installSubagentReasoningChain(second.ctx, null), false);

		const spec = () => makeSpec({ agentOptions: { provider: "ollama", model: "child-model", reasoningEffort: undefined } });
		await sub.service.startActivation(spec());
		await sub.service.startActivation(spec());
		assert.equal(sub.calls.length, 2, "the original is called exactly once per delegation, even after a reload");
		assert.equal(sub.calls[0].spec.agentOptions.reasoningEffort, "high");

		for (const dispose of first.disposals) dispose();
		assert.notEqual(sub.service.startActivation, original, "an old bundle's disposal must not strip the newer wrapper");
		await sub.service.startActivation(spec());
		assert.equal(sub.calls.length, 3);
		assert.equal(sub.calls[2].spec.agentOptions.reasoningEffort, "high");

		for (const dispose of second.disposals) dispose();
		assert.equal(sub.service.startActivation, original, "unload restores the original method");
		for (const key of Object.keys(sub.service)) assert.ok(!key.startsWith("__mtw"), "no private markers are left behind");
	});

	it("stays usable when there is no subagent service at all", () => {
		const { routes } = mountHost({});
		assert.ok(routes.some((route) => route.path === "/model-tweaks/api"), "the Settings API still registers");
	});
});

// -- client Settings page ------------------------------------------------------
describe("subagent reasoning chain: client page (v1.20)", () => {
	const pageValue = () => ({
		providers: [{
			provider: "ollama", displayName: "Ollama", declared: true, error: null,
			models: [{ provider: "ollama", id: "m1", name: "m1", effective: { contextWindow: 8192, maxTokens: 4096, input: ["text"], reasoningEfforts: { high: "high" } }, userDeclared: {} }]
		}],
		models: [{ provider: "ollama", id: "m1", name: "m1", effective: { contextWindow: 8192, maxTokens: 4096, input: ["text"], reasoningEfforts: { high: "high" } }, userDeclared: {} }],
		presets: {
			...client.DEFAULT_PRESETS,
			reasoningLevels: ["off", "low", "medium", "high", "max"],
			reasoningPresets: [],
			reasoningChain: ["high", "low"],
			rememberEffort: true,
			useReasoningChain: true,
			subagentReasoningChain: ["high", "medium", "low"],
			useSubagentReasoningChain: true
		},
		writable: true, revision: 1, modalities: ["text"], warnings: []
	});

	const mountUi = async () => {
		const mounted = mountClient({
			value: {
				get: () => pageValue(),
				presets: (record) => ({ presets: record.body.payload })
			}
		});
		const instance = createInstance();
		const props = { t: mounted.ctx.locale.bind("dsh-model-tweaks"), locale: mounted.ctx.locale };
		const render = () => collect(renderComponent(instance, mounted.component("settings.section"), props));
		// The mini runtime runs effects on a render; mount once before waiting for the fetch reply.
		render();
		await flush(5);
		return { ...mounted, render };
	};

	const buttonText = (button) => collectStrings(button.props?.children ?? []).join(" ");
	const buttonsOf = (elements) => findAllByType(elements, "button");
	const buttonMatching = (elements, pattern) => buttonsOf(elements).find((button) => pattern.test(buttonText(button)));
	const click = async (element) => {
		assert.ok(element, "expected a clickable element");
		assert.equal(typeof element.props?.onClick, "function");
		const result = element.props.onClick({ target: {}, currentTarget: {}, preventDefault() {}, stopPropagation() {} });
		if (result !== null && typeof result === "object" && typeof result.then === "function") await result;
	};
	const checkboxesOf = (elements) => findAllByType(elements, "input").filter((element) => element.props?.type === "checkbox");
	const stringsOf = (elements) => elements.flatMap((element) => collectStrings(element.props?.children ?? []));
	const textHas = (elements, pattern) => stringsOf(elements).some((value) => pattern.test(value));
	const saveCalls = (calls) => calls.filter((call) => String(call.url).endsWith("/model-tweaks/api/presets") && call.body?.action === "save");

	it("back-fills the subagent fields independently in withChainDefaults", () => {
		const filled = client.withChainDefaults({ reasoningChain: ["low"], rememberEffort: false, useReasoningChain: false });
		assert.deepStrictEqual(filled.subagentReasoningChain, ["high", "medium", "low"], "the subagent chain falls back to its own built-in default, never the main chain");
		assert.equal(filled.useSubagentReasoningChain, true, "the subagent switch defaults on");
		assert.deepStrictEqual(filled.reasoningChain, ["low"], "the main chain is untouched");
		assert.equal(filled.useReasoningChain, false);
		const explicit = client.withChainDefaults({ ...client.DEFAULT_PRESETS, subagentReasoningChain: [], useSubagentReasoningChain: false });
		assert.deepStrictEqual(explicit.subagentReasoningChain, [], "an explicit empty chain is preserved");
		assert.equal(explicit.useSubagentReasoningChain, false, "an explicit off switch is preserved");
	});

	it("shows the subagent card; the switch is draft-only and its own Apply sends the whole document", async () => {
		const mounted = await mountUi();
		let elements = mounted.render();
		await click(buttonMatching(elements, /^Presets$/));
		elements = mounted.render();
		const header = buttonMatching(elements, /Subagent Default Reasoning/);
		assert.ok(header, "the Presets tab must list the subagent chain card");
		assert.equal(checkboxesOf(elements).length, 0, "cards start collapsed");
		await click(header);
		elements = mounted.render();
		const switches = checkboxesOf(elements);
		assert.equal(switches.length, 1, "the open subagent card has exactly one switch");
		assert.equal(switches[0].props.checked, true, "the switch mirrors useSubagentReasoningChain");
		assert.ok(textHas(elements, /high/i) && textHas(elements, /medium/i), "the chain levels are rendered");
		assert.ok(textHas(elements, /Default \(fallback/), "the fixed Default fallback row is rendered");
		const callsBefore = mounted.calls.length;
		switches[0].props.onChange({ target: { checked: false }, currentTarget: { checked: false }, preventDefault() {}, stopPropagation() {} });
		elements = mounted.render();
		assert.equal(checkboxesOf(elements)[0].props.checked, false, "the switch reflects the draft immediately");
		assert.equal(mounted.calls.length, callsBefore, "flipping the switch must not write anything yet");
		const apply = buttonMatching(elements, /^Apply$/);
		assert.ok(apply && apply.props.disabled !== true, "the card's Apply is enabled by the draft");
		await click(apply);
		await flush(5);
		const saves = saveCalls(mounted.calls);
		assert.equal(saves.length, 1, "Apply sends exactly one whole-document save");
		assert.equal(saves[0].body.payload.useSubagentReasoningChain, false, "the subagent switch rides along");
		assert.deepStrictEqual(saves[0].body.payload.subagentReasoningChain, ["high", "medium", "low"], "its independent chain rides along");
		assert.deepStrictEqual(saves[0].body.payload.reasoningChain, ["high", "low"], "the main chain is untouched");
		assert.equal(saves[0].body.payload.useReasoningChain, true, "the main chain switch is untouched");
		assert.equal(saves[0].body.payload.rememberEffort, true, "the memory switch is untouched");
		elements = mounted.render();
		assert.equal(buttonMatching(elements, /^Apply$/).props.disabled, true, "after the save the card is clean again");
		assert.equal(checkboxesOf(elements)[0].props.checked, false);
	});

	it("edits only the subagent chain: remove and add are draft-only and never touch the main chain", async () => {
		const mounted = await mountUi();
		let elements = mounted.render();
		await click(buttonMatching(elements, /^Presets$/));
		elements = mounted.render();
		await click(buttonMatching(elements, /Subagent Default Reasoning/));
		elements = mounted.render();
		const deletes = buttonsOf(elements).filter((button) => /^Delete$/.test(buttonText(button)));
		assert.equal(deletes.length, 3, "High, Medium and Low each own a Delete; the Default tail has none");
		await click(deletes[0]);
		elements = mounted.render();
		assert.equal(saveCalls(mounted.calls).length, 0, "removing a chain level must not write yet");
		const select = findAllByType(elements, "select").find((candidate) => findOptions(candidate).some((value) => value === "high"));
		assert.ok(select, "the add-level select offers the declared level that is no longer in the chain");
		select.props.onChange({ target: { value: "high" }, currentTarget: { value: "high" }, preventDefault() {}, stopPropagation() {} });
		elements = mounted.render();
		await click(buttonMatching(elements, /^Apply$/));
		await flush(5);
		const saves = saveCalls(mounted.calls);
		assert.equal(saves.length, 1);
		assert.deepStrictEqual(saves[0].body.payload.subagentReasoningChain, ["medium", "low", "high"], "removing High then adding it puts it at the end of the subagent chain only");
		assert.deepStrictEqual(saves[0].body.payload.reasoningChain, ["high", "low"], "the main chain keeps its own order");
	});

	const findOptions = (select) => findAllByType(collect(select.props?.children ?? []), "option").map((option) => String(option.props?.value ?? ""));

	it("renames and removes a reasoning level and follows through to the subagent chain", async () => {
		const mounted = await mountUi();
		let elements = mounted.render();
		await click(buttonMatching(elements, /^Presets$/));
		elements = mounted.render();
		await click(buttonMatching(elements, /Reasoning Levels$/));
		elements = mounted.render();
		// Levels in order: off, low, medium, high, max — the 4th Edit renames "high".
		const edits = buttonsOf(elements).filter((button) => /^Edit$/.test(buttonText(button)));
		assert.equal(edits.length, 5);
		await click(edits[3]);
		elements = mounted.render();
		const input = findAllByType(elements, "input").find((element) => element.props?.type !== "checkbox");
		assert.equal(input.props.value, "high");
		input.props.onChange({ target: { value: "ultra" }, currentTarget: { value: "ultra" }, preventDefault() {}, stopPropagation() {} });
		elements = mounted.render();
		await click(buttonMatching(elements, /^Save$/));
		elements = mounted.render();
		await click(buttonMatching(elements, /^Apply$/));
		await flush(5);
		let saves = saveCalls(mounted.calls);
		assert.equal(saves.length, 1);
		assert.ok(saves[0].body.payload.reasoningLevels.includes("ultra") && !saves[0].body.payload.reasoningLevels.includes("high"));
		assert.deepStrictEqual(saves[0].body.payload.reasoningChain, ["ultra", "low"], "the main chain follows the rename");
		assert.deepStrictEqual(saves[0].body.payload.subagentReasoningChain, ["ultra", "medium", "low"], "the subagent chain follows the rename too");
		elements = mounted.render();
		// The 4th Delete now removes "ultra" from the same open card.
		const deletes = buttonsOf(elements).filter((button) => /^Delete$/.test(buttonText(button)));
		assert.equal(deletes.length, 5);
		await click(deletes[3]);
		elements = mounted.render();
		await click(buttonMatching(elements, /^Apply$/));
		await flush(5);
		saves = saveCalls(mounted.calls);
		assert.equal(saves.length, 2);
		assert.ok(!saves[1].body.payload.reasoningLevels.includes("ultra"));
		assert.deepStrictEqual(saves[1].body.payload.reasoningChain, ["low"], "removing a level drops it from the main chain");
		assert.deepStrictEqual(saves[1].body.payload.subagentReasoningChain, ["medium", "low"], "and from the subagent chain as well");
	});
});
