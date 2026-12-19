/**
 * v1.20 — the Settings-navigation glyph for the Model Capabilities section.
 *
 * The shell renders `settings.section.icon` beside a section's label and falls back to its own
 * gear when none is registered. The plugin registers its own monochrome tuning-slider glyph on
 * that slot under the section id, mirroring the plugin icon.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collect, findAllByType, loadClient, mountClient } from "./support/harness.mjs";

const client = loadClient();

const mount = () => mountClient({ value: { get: () => ({ presets: client.DEFAULT_PRESETS }) } });

describe("settings navigation icon (v1.20)", () => {
	it("registers a settings.section.icon whose id equals the settings.section id", () => {
		const mounted = mount();
		const section = mounted.registered.find((entry) => entry.options?.name === "settings.section");
		const icon = mounted.registered.find((entry) => entry.options?.name === "settings.section.icon");
		assert.ok(section, "the settings.section registration must exist");
		assert.ok(icon, "the settings.section.icon registration must exist");
		assert.equal(section.options.id, "model-tweaks");
		assert.equal(icon.options.id, section.options.id, "the shell matches icons by the section id; a different id never renders");
		assert.equal(typeof icon.component, "function");
		assert.equal(typeof mounted.plugin.ModelTweaksNavIcon, "function", "the glyph is exported so tests can pin it");
		assert.equal(mounted.plugin.ModelTweaksNavIcon, icon.component, "the registered component is this bundle's exported glyph");
		assert.ok(mounted.injections.includes("settings.section.icon"), "the icon slot is injected like every other slot");
		assert.equal(mounted.component("settings.section.icon"), icon.component);
		assert.ok(mounted.component("settings.section"), "the settings page itself is still registered");
	});

	it("draws three monochrome tuning sliders on a 24 grid and follows the shell's size", () => {
		const icon = mount().component("settings.section.icon");
		const elements = collect(icon({ size: 16, active: true }));
		const svg = elements.find((element) => element.type === "svg");
		assert.ok(svg, "the glyph is an inline <svg>");
		assert.equal(svg.props.width, 16);
		assert.equal(svg.props.height, 16);
		assert.equal(svg.props.viewBox, "0 0 24 24");
		assert.equal(svg.props.fill, "none");
		assert.equal(svg.props["aria-hidden"], true, "the glyph is decorative: the label supplies the accessible name");

		const rails = findAllByType(elements, "path");
		assert.equal(rails.length, 1, "three rails share one path");
		assert.equal(rails[0].props.stroke, "currentColor", "the glyph inherits the shell's navigation colour, no hard-coded blue");
		assert.equal(rails[0].props.strokeLinecap, "round");
		assert.equal((rails[0].props.d.match(/M/g) ?? []).length, 3, "three horizontal rails");
		const knobs = findAllByType(elements, "circle");
		assert.equal(knobs.length, 3, "one knob per rail");
		assert.deepEqual(knobs.map((knob) => [knob.props.cx, knob.props.cy]), [[15.5, 6.5], [8, 12], [13.5, 17.5]], "knobs sit right, left, centre-right — the plugin icon's order");
		for (const knob of knobs) assert.equal(knob.props.fill, "currentColor");
		for (const element of elements) {
			for (const key of ["fill", "stroke"]) {
				const value = element.props?.[key];
				if (value !== undefined) assert.match(String(value), /^(none|currentColor)$/, "only currentColor / none may be used for colour");
			}
		}
		assert.equal(collect(icon({ size: 20 })).find((element) => element.type === "svg").props.width, 20, "the owner's size is honoured");
		assert.equal(collect(icon({})).find((element) => element.type === "svg").props.width, 16, "defaults to the navigation row's 16px");
	});
});
