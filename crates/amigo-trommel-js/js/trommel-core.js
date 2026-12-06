// \0rolldown/runtime.js
var __defProp = Object.defineProperty;
var __exportAll = (all, flags) => {
	let target = Object.setPrototypeOf({}, null);
	for (var name in all) __defProp(target, name, {
		get: all[name],
		enumerable: true
	});
	if (!(flags & 1)) __defProp(target, Symbol.toStringTag, { value: "Module" });
	return flags & 2 ? target : Object.preventExtensions(target);
};
// src/types/errors.ts
/** Base class of all runtime errors. */
var AudioEngineError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "AudioEngineError";
	}
};
/** A voice could not be loaded (invalid definition, missing sample, ...). */
var VoiceLoadError = class extends AudioEngineError {
	voiceId;
	constructor(voiceId, message) {
		super(`voice "${voiceId}": ${message}`);
		this.voiceId = voiceId;
		this.name = "VoiceLoadError";
	}
};
/** A voice definition failed validation. */
var VoiceDefinitionError = class extends Error {
	path;
	constructor(message, path) {
		super(`${path}: ${message}`);
		this.path = path;
		this.name = "VoiceDefinitionError";
	}
};
// src/voice/validate.ts
/** Throws unless `value` is a finite number within `[min, max]`. */
function checkRange(path, value, min, max) {
	if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw new VoiceDefinitionError(`expected a number in [${min}, ${max}], got ${String(value)}`, path);
	return value;
}
/** Throws unless `value` is a finite number `>= min`. */
function checkMin(path, value, min) {
	return checkRange(path, value, min, Number.POSITIVE_INFINITY);
}
/** Throws unless `value` is one of `allowed`. */
function checkOneOf(path, value, allowed) {
	if (!allowed.includes(value)) throw new VoiceDefinitionError(`expected one of ${allowed.join(", ")}, got ${String(value)}`, path);
	return value;
}
var NOTE_RE$1 = /^[A-Ga-g](#|b|s)*-?\d+$/;
function checkNote(path, value) {
	if (typeof value === "number") return checkRange(path, value, 0, 127);
	if (!NOTE_RE$1.test(value)) throw new VoiceDefinitionError(`invalid note name "${value}"`, path);
	return value;
}
// src/voice/define-voice.ts
/** Remembered instance ids per voice object (oldest dropped beyond this). */
var MAX_TRACKED_INSTANCES = 256;
var STANDARD_PARAMS = /* @__PURE__ */ new Set([
	"pitch",
	"velocity",
	"pan"
]);
var VoiceImpl = class {
	__voiceDefinition;
	#binding;
	#instances = /* @__PURE__ */ new Set();
	constructor(definition) {
		this.__voiceDefinition = definition;
	}
	get __voiceId() {
		return this.#binding?.id ?? "";
	}
	bind(engine, id) {
		this.#binding = {
			engine,
			id
		};
		this.#instances.clear();
	}
	trigger(params) {
		const binding = this.#binding;
		if (!binding) throw new AudioEngineError("voice is not loaded into an engine; call engine.loadVoice() first");
		const { engine, id } = binding;
		const instanceId = engine.trigger(id, params);
		this.#instances.add(instanceId);
		if (this.#instances.size > MAX_TRACKED_INSTANCES) {
			const oldest = this.#instances.values().next().value;
			if (oldest !== void 0) this.#instances.delete(oldest);
		}
		return {
			voiceId: id,
			instanceId,
			release: () => {
				this.#instances.delete(instanceId);
				engine.release(instanceId);
			},
			stop: () => {
				this.#instances.delete(instanceId);
				engine.stop(instanceId);
			},
			setParam: (name, value) => engine.setInstanceParam(instanceId, name, value)
		};
	}
	release() {
		const binding = this.#binding;
		if (!binding) return;
		for (const instanceId of this.#instances) binding.engine.release(instanceId);
		this.#instances.clear();
	}
};
/** Whether `value` is a voice created by {@link defineVoice}. */
function isVoice(value) {
	return value instanceof VoiceImpl;
}
/** Binds a voice to the engine it was loaded into (used by engine bridges). */
function bindVoice(voice, engine, id) {
	if (voice instanceof VoiceImpl) voice.bind(engine, id);
}
/** Returns the serializable definition of a voice or definition. */
function voiceDefinitionOf(voice) {
	return isVoice(voice) ? voice.__voiceDefinition : voice;
}
function validatePolyphony(p) {
	if (p === "mono") return p;
	if (typeof p !== "object" || p === null || !Number.isInteger(p.poly)) throw new VoiceDefinitionError("expected \"mono\" or { poly: n }", "polyphony");
	checkRange("polyphony.poly", p.poly, 1, 256);
	const stealing = checkOneOf("polyphony.stealing", p.stealing ?? "oldest", [
		"oldest",
		"quietest",
		"similar"
	]);
	return {
		poly: p.poly,
		stealing
	};
}
/**
* Defines a voice: `[Sample] → [Modulation] → [Filter] → [FX-Chain]`.
*
* The declared `externalParams` become type-checked trigger parameters:
* `kick.trigger({ punch: 1 })` compiles only when `'punch'` is declared.
*/
function defineVoice(input) {
	if (input.source?.kind !== "sample") throw new VoiceDefinitionError("expected a source created by sample()", "source");
	const definition = { source: input.source };
	if (input.modulation?.length) definition.modulation = [...input.modulation];
	if (input.filter) definition.filter = input.filter;
	if (input.fx?.length) definition.fx = [...input.fx];
	const externalParams = [...input.externalParams ?? []];
	const seen = /* @__PURE__ */ new Set();
	for (const name of externalParams) {
		if (typeof name !== "string" || name.length === 0) throw new VoiceDefinitionError("parameter names must be non-empty strings", "externalParams");
		if (seen.has(name)) throw new VoiceDefinitionError(`duplicate parameter "${name}"`, "externalParams");
		seen.add(name);
	}
	if (externalParams.length) definition.externalParams = externalParams;
	if (input.paramBindings) {
		for (const [name, binding] of Object.entries(input.paramBindings)) {
			if (!seen.has(name) && !STANDARD_PARAMS.has(name)) throw new VoiceDefinitionError(`"${name}" is not declared in externalParams`, `paramBindings.${name}`);
			const b = binding;
			if (b.type === "enum") {
				for (const entry of b.bindings ?? []) if (entry.when === void 0 || !b.values?.includes(entry.when)) throw new VoiceDefinitionError(`"${String(entry.when)}" is not one of values`, `paramBindings.${name}`);
			} else if (b.type !== "continuous") throw new VoiceDefinitionError("type must be \"enum\" or \"continuous\"", `paramBindings.${name}`);
		}
		definition.paramBindings = input.paramBindings;
	}
	definition.polyphony = validatePolyphony(input.polyphony ?? "mono");
	return new VoiceImpl(definition);
}
// src/voice/voice-source.ts
/** Sample-based voice source. */
function sample(options) {
	if (typeof options.file !== "string" || options.file.length === 0) throw new VoiceDefinitionError("must be a non-empty path", "source.file");
	const source = {
		kind: "sample",
		file: options.file,
		rootNote: checkNote("source.rootNote", options.rootNote ?? "C4"),
		loop: options.loop ?? false,
		startOffset: checkMin("source.startOffset", options.startOffset ?? 0, 0),
		reverse: options.reverse ?? false,
		detune: checkRange("source.detune", options.detune ?? 0, -100, 100)
	};
	if (options.loopStart !== void 0) source.loopStart = checkMin("source.loopStart", options.loopStart, 0);
	if (options.loopEnd !== void 0) source.loopEnd = checkMin("source.loopEnd", options.loopEnd, 0);
	if (source.loopStart !== void 0 && source.loopEnd !== void 0 && source.loopEnd <= source.loopStart) throw new VoiceDefinitionError("loopEnd must be greater than loopStart", "source.loopEnd");
	return source;
}
// src/voice/modulation.ts
/** ADSR envelope modulation slot. Times in seconds. */
function envelope(options) {
	return {
		kind: "envelope",
		target: options.target,
		attack: checkMin("envelope.attack", options.attack, 0),
		decay: checkMin("envelope.decay", options.decay, 0),
		sustain: checkRange("envelope.sustain", options.sustain, 0, 1),
		release: checkMin("envelope.release", options.release, 0),
		amount: checkRange("envelope.amount", options.amount ?? 1, -1e400, 1e400),
		curve: checkOneOf("envelope.curve", options.curve ?? "exp", [
			"linear",
			"exp",
			"log"
		])
	};
}
/** LFO modulation slot. */
function lfo(options) {
	return {
		kind: "lfo",
		target: options.target,
		waveform: checkOneOf("lfo.waveform", options.waveform, [
			"sine",
			"triangle",
			"square",
			"sawtooth",
			"random"
		]),
		rate: checkMin("lfo.rate", options.rate, 0),
		amount: checkRange("lfo.amount", options.amount, -1e400, 1e400),
		phase: checkRange("lfo.phase", options.phase ?? 0, 0, 1),
		sync: checkOneOf("lfo.sync", options.sync ?? "free", ["free", "tempo"])
	};
}
// src/voice/filter.ts
/** The voice's state-variable filter slot. */
function filter(options) {
	return {
		type: checkOneOf("filter.type", options.type, [
			"lowpass",
			"highpass",
			"bandpass",
			"notch",
			"bypass"
		]),
		cutoff: checkRange("filter.cutoff", options.cutoff ?? 2e4, 10, 24e3),
		resonance: checkRange("filter.resonance", options.resonance ?? 0, 0, 1),
		drive: checkRange("filter.drive", options.drive ?? 0, 0, 1)
	};
}
// src/voice/fx/index.ts
var unit = (path, v) => checkRange(path, v, 0, 1);
function distortion(options) {
	return {
		kind: "distortion",
		type: checkOneOf("distortion.type", options.type ?? "soft", [
			"soft",
			"hard",
			"foldback"
		]),
		drive: unit("distortion.drive", options.drive),
		mix: unit("distortion.mix", options.mix ?? 1)
	};
}
var BEAT_RE = /^\d+\/\d+$/;
function delay(options) {
	const { time } = options;
	if (typeof time === "string") {
		if (!BEAT_RE.test(time) || time.startsWith("0") || time.endsWith("/0")) throw new VoiceDefinitionError(`invalid beat notation "${time}"`, "delay.time");
	} else checkRange("delay.time", time, 0, 10);
	return {
		kind: "delay",
		time,
		feedback: checkRange("delay.feedback", options.feedback, 0, .99),
		mix: unit("delay.mix", options.mix),
		pingPong: options.pingPong ?? false
	};
}
function reverb(options = {}) {
	return {
		kind: "reverb",
		type: checkOneOf("reverb.type", options.type ?? "plate", [
			"plate",
			"hall",
			"spring"
		]),
		size: unit("reverb.size", options.size ?? .5),
		decay: checkRange("reverb.decay", options.decay ?? 1.5, .05, 30),
		mix: unit("reverb.mix", options.mix ?? .3)
	};
}
function chorus(options) {
	return {
		kind: "chorus",
		rate: checkRange("chorus.rate", options.rate, 0, 20),
		depth: unit("chorus.depth", options.depth),
		mix: unit("chorus.mix", options.mix)
	};
}
function bitcrusher(options) {
	return {
		kind: "bitcrusher",
		bits: checkRange("bitcrusher.bits", options.bits, 1, 16),
		sampleRate: checkMin("bitcrusher.sampleRate", options.sampleRate, 1),
		mix: unit("bitcrusher.mix", options.mix ?? 1)
	};
}
/** Bus compressor (mixer FX, not part of voices). */
function compressor(options = {}) {
	return {
		kind: "compressor",
		threshold: checkRange("compressor.threshold", options.threshold ?? -18, -80, 0),
		ratio: checkRange("compressor.ratio", options.ratio ?? 4, 1, 100),
		attack: checkRange("compressor.attack", options.attack ?? .01, 0, 1),
		release: checkRange("compressor.release", options.release ?? .1, .001, 5),
		makeup: checkRange("compressor.makeup", options.makeup ?? 0, -24, 24)
	};
}
/** Master limiter (mixer FX). */
function limiter(options = {}) {
	return {
		kind: "limiter",
		ceiling: checkRange("limiter.ceiling", options.ceiling ?? -.3, -24, 0),
		release: checkRange("limiter.release", options.release ?? .05, .001, 5)
	};
}
function eq3(options) {
	const db = (p, v) => checkRange(p, v, -24, 24);
	const fx = {
		kind: "eq3",
		low: db("eq3.low", options.low),
		mid: db("eq3.mid", options.mid),
		high: db("eq3.high", options.high),
		lowFreq: checkRange("eq3.lowFreq", options.lowFreq ?? 250, 20, 2e4),
		highFreq: checkRange("eq3.highFreq", options.highFreq ?? 4e3, 20, 2e4)
	};
	if (fx.highFreq <= fx.lowFreq) throw new VoiceDefinitionError("must be above lowFreq", "eq3.highFreq");
	return fx;
}
// src/voice/serialize.ts
/** JSON for the Rust core (`amigo_audio_core::VoiceDefinition::from_json`). */
function serializeVoiceDefinition(def) {
	return JSON.stringify(voiceDefinitionOf(def));
}
/** Parses a voice definition produced by {@link serializeVoiceDefinition}. */
function deserializeVoiceDefinition(json) {
	const value = JSON.parse(json);
	if (typeof value !== "object" || value === null || typeof value.source?.kind !== "string") throw new VoiceDefinitionError("not a voice definition", "$");
	return value;
}
// ../../node_modules/.pnpm/fraction.js@5.3.4/node_modules/fraction.js/dist/fraction.mjs
/**
*
* This class offers the possibility to calculate fractions.
* You can pass a fraction in different formats. Either as array, as double, as string or as an integer.
*
* Array/Object form
* [ 0 => <numerator>, 1 => <denominator> ]
* { n => <numerator>, d => <denominator> }
*
* Integer form
* - Single integer value as BigInt or Number
*
* Double form
* - Single double value as Number
*
* String form
* 123.456 - a simple double
* 123/456 - a string fraction
* 123.'456' - a double with repeating decimal places
* 123.(456) - synonym
* 123.45'6' - a double with repeating last place
* 123.45(6) - synonym
*
* Example:
* let f = new Fraction("9.4'31'");
* f.mul([-4, 3]).div(4.9);
*
*/
if (typeof BigInt === "undefined") BigInt = function(n) {
	if (isNaN(n)) throw new Error("");
	return n;
};
var C_ZERO = BigInt(0);
var C_ONE = BigInt(1);
var C_TWO = BigInt(2);
var C_THREE = BigInt(3);
var C_FIVE = BigInt(5);
var C_TEN = BigInt(10);
BigInt(Number.MAX_SAFE_INTEGER);
var MAX_CYCLE_LEN = 2e3;
var P$1 = {
	"s": C_ONE,
	"n": C_ZERO,
	"d": C_ONE
};
function assign(n, s) {
	try {
		n = BigInt(n);
	} catch (e) {
		throw InvalidParameter();
	}
	return n * s;
}
function ifloor(x) {
	return typeof x === "bigint" ? x : Math.floor(x);
}
function newFraction(n, d) {
	if (d === C_ZERO) throw DivisionByZero();
	const f = Object.create(Fraction.prototype);
	f["s"] = n < C_ZERO ? -C_ONE : C_ONE;
	n = n < C_ZERO ? -n : n;
	const a = gcd(n, d);
	f["n"] = n / a;
	f["d"] = d / a;
	return f;
}
var FACTORSTEPS = [
	C_TWO * C_TWO,
	C_TWO,
	C_TWO * C_TWO,
	C_TWO,
	C_TWO * C_TWO,
	C_TWO * C_THREE,
	C_TWO,
	C_TWO * C_THREE
];
function factorize(n) {
	const factors = Object.create(null);
	if (n <= C_ONE) {
		factors[n] = C_ONE;
		return factors;
	}
	const add = (p) => {
		factors[p] = (factors[p] || C_ZERO) + C_ONE;
	};
	while (n % C_TWO === C_ZERO) {
		add(C_TWO);
		n /= C_TWO;
	}
	while (n % C_THREE === C_ZERO) {
		add(C_THREE);
		n /= C_THREE;
	}
	while (n % C_FIVE === C_ZERO) {
		add(C_FIVE);
		n /= C_FIVE;
	}
	for (let si = 0, p = C_TWO + C_FIVE; p * p <= n;) {
		while (n % p === C_ZERO) {
			add(p);
			n /= p;
		}
		p += FACTORSTEPS[si];
		si = si + 1 & 7;
	}
	if (n > C_ONE) add(n);
	return factors;
}
var parse = function(p1, p2) {
	let n = C_ZERO, d = C_ONE, s = C_ONE;
	if (p1 === void 0 || p1 === null) {} else if (p2 !== void 0) {
		if (typeof p1 === "bigint") n = p1;
		else if (isNaN(p1)) throw InvalidParameter();
		else if (p1 % 1 !== 0) throw NonIntegerParameter();
		else n = BigInt(p1);
		if (typeof p2 === "bigint") d = p2;
		else if (isNaN(p2)) throw InvalidParameter();
		else if (p2 % 1 !== 0) throw NonIntegerParameter();
		else d = BigInt(p2);
		s = n * d;
	} else if (typeof p1 === "object") {
		if ("d" in p1 && "n" in p1) {
			n = BigInt(p1["n"]);
			d = BigInt(p1["d"]);
			if ("s" in p1) n *= BigInt(p1["s"]);
		} else if (0 in p1) {
			n = BigInt(p1[0]);
			if (1 in p1) d = BigInt(p1[1]);
		} else if (typeof p1 === "bigint") n = p1;
		else throw InvalidParameter();
		s = n * d;
	} else if (typeof p1 === "number") {
		if (isNaN(p1)) throw InvalidParameter();
		if (p1 < 0) {
			s = -C_ONE;
			p1 = -p1;
		}
		if (p1 % 1 === 0) n = BigInt(p1);
		else {
			let z = 1;
			let A = 0, B = 1;
			let C = 1, D = 1;
			let N = 1e7;
			if (p1 >= 1) {
				z = 10 ** Math.floor(1 + Math.log10(p1));
				p1 /= z;
			}
			while (B <= N && D <= N) {
				let M = (A + C) / (B + D);
				if (p1 === M) {
					if (B + D <= N) {
						n = A + C;
						d = B + D;
					} else if (D > B) {
						n = C;
						d = D;
					} else {
						n = A;
						d = B;
					}
					break;
				} else {
					if (p1 > M) {
						A += C;
						B += D;
					} else {
						C += A;
						D += B;
					}
					if (B > N) {
						n = C;
						d = D;
					} else {
						n = A;
						d = B;
					}
				}
			}
			n = BigInt(n) * BigInt(z);
			d = BigInt(d);
		}
	} else if (typeof p1 === "string") {
		let ndx = 0;
		let v = C_ZERO, w = C_ZERO, x = C_ZERO, y = C_ONE, z = C_ONE;
		let match = p1.replace(/_/g, "").match(/\d+|./g);
		if (match === null) throw InvalidParameter();
		if (match[ndx] === "-") {
			s = -C_ONE;
			ndx++;
		} else if (match[ndx] === "+") ndx++;
		if (match.length === ndx + 1) w = assign(match[ndx++], s);
		else if (match[ndx + 1] === "." || match[ndx] === ".") {
			if (match[ndx] !== ".") v = assign(match[ndx++], s);
			ndx++;
			if (ndx + 1 === match.length || match[ndx + 1] === "(" && match[ndx + 3] === ")" || match[ndx + 1] === "'" && match[ndx + 3] === "'") {
				w = assign(match[ndx], s);
				y = C_TEN ** BigInt(match[ndx].length);
				ndx++;
			}
			if (match[ndx] === "(" && match[ndx + 2] === ")" || match[ndx] === "'" && match[ndx + 2] === "'") {
				x = assign(match[ndx + 1], s);
				z = C_TEN ** BigInt(match[ndx + 1].length) - C_ONE;
				ndx += 3;
			}
		} else if (match[ndx + 1] === "/" || match[ndx + 1] === ":") {
			w = assign(match[ndx], s);
			y = assign(match[ndx + 2], C_ONE);
			ndx += 3;
		} else if (match[ndx + 3] === "/" && match[ndx + 1] === " ") {
			v = assign(match[ndx], s);
			w = assign(match[ndx + 2], s);
			y = assign(match[ndx + 4], C_ONE);
			ndx += 5;
		}
		if (match.length <= ndx) {
			d = y * z;
			s = n = x + d * v + z * w;
		} else throw InvalidParameter();
	} else if (typeof p1 === "bigint") {
		n = p1;
		s = p1;
		d = C_ONE;
	} else throw InvalidParameter();
	if (d === C_ZERO) throw DivisionByZero();
	P$1["s"] = s < C_ZERO ? -C_ONE : C_ONE;
	P$1["n"] = n < C_ZERO ? -n : n;
	P$1["d"] = d < C_ZERO ? -d : d;
};
function modpow(b, e, m) {
	let r = C_ONE;
	for (; e > C_ZERO; b = b * b % m, e >>= C_ONE) if (e & C_ONE) r = r * b % m;
	return r;
}
function cycleLen(n, d) {
	for (; d % C_TWO === C_ZERO; d /= C_TWO);
	for (; d % C_FIVE === C_ZERO; d /= C_FIVE);
	if (d === C_ONE) return C_ZERO;
	let rem = C_TEN % d;
	let t = 1;
	for (; rem !== C_ONE; t++) {
		rem = rem * C_TEN % d;
		if (t > MAX_CYCLE_LEN) return C_ZERO;
	}
	return BigInt(t);
}
function cycleStart(n, d, len) {
	let rem1 = C_ONE;
	let rem2 = modpow(C_TEN, len, d);
	for (let t = 0; t < 300; t++) {
		if (rem1 === rem2) return BigInt(t);
		rem1 = rem1 * C_TEN % d;
		rem2 = rem2 * C_TEN % d;
	}
	return 0;
}
function gcd(a, b) {
	if (!a) return b;
	if (!b) return a;
	while (1) {
		a %= b;
		if (!a) return b;
		b %= a;
		if (!b) return a;
	}
}
/**
* Module constructor
*
* @constructor
* @param {number|Fraction=} a
* @param {number=} b
*/
function Fraction(a, b) {
	parse(a, b);
	if (this instanceof Fraction) {
		a = gcd(P$1["d"], P$1["n"]);
		this["s"] = P$1["s"];
		this["n"] = P$1["n"] / a;
		this["d"] = P$1["d"] / a;
	} else return newFraction(P$1["s"] * P$1["n"], P$1["d"]);
}
var DivisionByZero = function() {
	return /* @__PURE__ */ new Error("Division by Zero");
};
var InvalidParameter = function() {
	return /* @__PURE__ */ new Error("Invalid argument");
};
var NonIntegerParameter = function() {
	return /* @__PURE__ */ new Error("Parameters must be integer");
};
Fraction.prototype = {
	"s": C_ONE,
	"n": C_ZERO,
	"d": C_ONE,
	/**
	* Calculates the absolute value
	*
	* Ex: new Fraction(-4).abs() => 4
	**/
	"abs": function() {
		return newFraction(this["n"], this["d"]);
	},
	/**
	* Inverts the sign of the current fraction
	*
	* Ex: new Fraction(-4).neg() => 4
	**/
	"neg": function() {
		return newFraction(-this["s"] * this["n"], this["d"]);
	},
	/**
	* Adds two rational numbers
	*
	* Ex: new Fraction({n: 2, d: 3}).add("14.9") => 467 / 30
	**/
	"add": function(a, b) {
		parse(a, b);
		return newFraction(this["s"] * this["n"] * P$1["d"] + P$1["s"] * this["d"] * P$1["n"], this["d"] * P$1["d"]);
	},
	/**
	* Subtracts two rational numbers
	*
	* Ex: new Fraction({n: 2, d: 3}).add("14.9") => -427 / 30
	**/
	"sub": function(a, b) {
		parse(a, b);
		return newFraction(this["s"] * this["n"] * P$1["d"] - P$1["s"] * this["d"] * P$1["n"], this["d"] * P$1["d"]);
	},
	/**
	* Multiplies two rational numbers
	*
	* Ex: new Fraction("-17.(345)").mul(3) => 5776 / 111
	**/
	"mul": function(a, b) {
		parse(a, b);
		return newFraction(this["s"] * P$1["s"] * this["n"] * P$1["n"], this["d"] * P$1["d"]);
	},
	/**
	* Divides two rational numbers
	*
	* Ex: new Fraction("-17.(345)").inverse().div(3)
	**/
	"div": function(a, b) {
		parse(a, b);
		return newFraction(this["s"] * P$1["s"] * this["n"] * P$1["d"], this["d"] * P$1["n"]);
	},
	/**
	* Clones the actual object
	*
	* Ex: new Fraction("-17.(345)").clone()
	**/
	"clone": function() {
		return newFraction(this["s"] * this["n"], this["d"]);
	},
	/**
	* Calculates the modulo of two rational numbers - a more precise fmod
	*
	* Ex: new Fraction('4.(3)').mod([7, 8]) => (13/3) % (7/8) = (5/6)
	* Ex: new Fraction(20, 10).mod().equals(0) ? "is Integer"
	**/
	"mod": function(a, b) {
		if (a === void 0) return newFraction(this["s"] * this["n"] % this["d"], C_ONE);
		parse(a, b);
		if (C_ZERO === P$1["n"] * this["d"]) throw DivisionByZero();
		/**
		* I derived the rational modulo similar to the modulo for integers
		*
		* https://raw.org/book/analysis/rational-numbers/
		*
		*    n1/d1 = (n2/d2) * q + r, where 0 ≤ r < n2/d2
		* => d2 * n1 = n2 * d1 * q + d1 * d2 * r
		* => r = (d2 * n1 - n2 * d1 * q) / (d1 * d2)
		*      = (d2 * n1 - n2 * d1 * floor((d2 * n1) / (n2 * d1))) / (d1 * d2)
		*      = ((d2 * n1) % (n2 * d1)) / (d1 * d2)
		*/
		return newFraction(this["s"] * (P$1["d"] * this["n"]) % (P$1["n"] * this["d"]), P$1["d"] * this["d"]);
	},
	/**
	* Calculates the fractional gcd of two rational numbers
	*
	* Ex: new Fraction(5,8).gcd(3,7) => 1/56
	*/
	"gcd": function(a, b) {
		parse(a, b);
		return newFraction(gcd(P$1["n"], this["n"]) * gcd(P$1["d"], this["d"]), P$1["d"] * this["d"]);
	},
	/**
	* Calculates the fractional lcm of two rational numbers
	*
	* Ex: new Fraction(5,8).lcm(3,7) => 15
	*/
	"lcm": function(a, b) {
		parse(a, b);
		if (P$1["n"] === C_ZERO && this["n"] === C_ZERO) return newFraction(C_ZERO, C_ONE);
		return newFraction(P$1["n"] * this["n"], gcd(P$1["n"], this["n"]) * gcd(P$1["d"], this["d"]));
	},
	/**
	* Gets the inverse of the fraction, means numerator and denominator are exchanged
	*
	* Ex: new Fraction([-3, 4]).inverse() => -4 / 3
	**/
	"inverse": function() {
		return newFraction(this["s"] * this["d"], this["n"]);
	},
	/**
	* Calculates the fraction to some integer exponent
	*
	* Ex: new Fraction(-1,2).pow(-3) => -8
	*/
	"pow": function(a, b) {
		parse(a, b);
		if (P$1["d"] === C_ONE) {
			if (P$1["s"] < C_ZERO) return newFraction((this["s"] * this["d"]) ** P$1["n"], this["n"] ** P$1["n"]);
			else return newFraction((this["s"] * this["n"]) ** P$1["n"], this["d"] ** P$1["n"]);
		}
		if (this["s"] < C_ZERO) return null;
		let N = factorize(this["n"]);
		let D = factorize(this["d"]);
		let n = C_ONE;
		let d = C_ONE;
		for (let k in N) {
			if (k === "1") continue;
			if (k === "0") {
				n = C_ZERO;
				break;
			}
			N[k] *= P$1["n"];
			if (N[k] % P$1["d"] === C_ZERO) N[k] /= P$1["d"];
			else return null;
			n *= BigInt(k) ** N[k];
		}
		for (let k in D) {
			if (k === "1") continue;
			D[k] *= P$1["n"];
			if (D[k] % P$1["d"] === C_ZERO) D[k] /= P$1["d"];
			else return null;
			d *= BigInt(k) ** D[k];
		}
		if (P$1["s"] < C_ZERO) return newFraction(d, n);
		return newFraction(n, d);
	},
	/**
	* Calculates the logarithm of a fraction to a given rational base
	*
	* Ex: new Fraction(27, 8).log(9, 4) => 3/2
	*/
	"log": function(a, b) {
		parse(a, b);
		if (this["s"] <= C_ZERO || P$1["s"] <= C_ZERO) return null;
		const allPrimes = Object.create(null);
		const baseFactors = factorize(P$1["n"]);
		const T1 = factorize(P$1["d"]);
		const numberFactors = factorize(this["n"]);
		const T2 = factorize(this["d"]);
		for (const prime in T1) baseFactors[prime] = (baseFactors[prime] || C_ZERO) - T1[prime];
		for (const prime in T2) numberFactors[prime] = (numberFactors[prime] || C_ZERO) - T2[prime];
		for (const prime in baseFactors) {
			if (prime === "1") continue;
			allPrimes[prime] = true;
		}
		for (const prime in numberFactors) {
			if (prime === "1") continue;
			allPrimes[prime] = true;
		}
		let retN = null;
		let retD = null;
		for (const prime in allPrimes) {
			const baseExponent = baseFactors[prime] || C_ZERO;
			const numberExponent = numberFactors[prime] || C_ZERO;
			if (baseExponent === C_ZERO) {
				if (numberExponent !== C_ZERO) return null;
				continue;
			}
			let curN = numberExponent;
			let curD = baseExponent;
			const gcdValue = gcd(curN, curD);
			curN /= gcdValue;
			curD /= gcdValue;
			if (retN === null && retD === null) {
				retN = curN;
				retD = curD;
			} else if (curN * retD !== retN * curD) return null;
		}
		return retN !== null && retD !== null ? newFraction(retN, retD) : null;
	},
	/**
	* Check if two rational numbers are the same
	*
	* Ex: new Fraction(19.6).equals([98, 5]);
	**/
	"equals": function(a, b) {
		parse(a, b);
		return this["s"] * this["n"] * P$1["d"] === P$1["s"] * P$1["n"] * this["d"];
	},
	/**
	* Check if this rational number is less than another
	*
	* Ex: new Fraction(19.6).lt([98, 5]);
	**/
	"lt": function(a, b) {
		parse(a, b);
		return this["s"] * this["n"] * P$1["d"] < P$1["s"] * P$1["n"] * this["d"];
	},
	/**
	* Check if this rational number is less than or equal another
	*
	* Ex: new Fraction(19.6).lt([98, 5]);
	**/
	"lte": function(a, b) {
		parse(a, b);
		return this["s"] * this["n"] * P$1["d"] <= P$1["s"] * P$1["n"] * this["d"];
	},
	/**
	* Check if this rational number is greater than another
	*
	* Ex: new Fraction(19.6).lt([98, 5]);
	**/
	"gt": function(a, b) {
		parse(a, b);
		return this["s"] * this["n"] * P$1["d"] > P$1["s"] * P$1["n"] * this["d"];
	},
	/**
	* Check if this rational number is greater than or equal another
	*
	* Ex: new Fraction(19.6).lt([98, 5]);
	**/
	"gte": function(a, b) {
		parse(a, b);
		return this["s"] * this["n"] * P$1["d"] >= P$1["s"] * P$1["n"] * this["d"];
	},
	/**
	* Compare two rational numbers
	* < 0 iff this < that
	* > 0 iff this > that
	* = 0 iff this = that
	*
	* Ex: new Fraction(19.6).compare([98, 5]);
	**/
	"compare": function(a, b) {
		parse(a, b);
		let t = this["s"] * this["n"] * P$1["d"] - P$1["s"] * P$1["n"] * this["d"];
		return (C_ZERO < t) - (t < C_ZERO);
	},
	/**
	* Calculates the ceil of a rational number
	*
	* Ex: new Fraction('4.(3)').ceil() => (5 / 1)
	**/
	"ceil": function(places) {
		places = C_TEN ** BigInt(places || 0);
		return newFraction(ifloor(this["s"] * places * this["n"] / this["d"]) + (places * this["n"] % this["d"] > C_ZERO && this["s"] >= C_ZERO ? C_ONE : C_ZERO), places);
	},
	/**
	* Calculates the floor of a rational number
	*
	* Ex: new Fraction('4.(3)').floor() => (4 / 1)
	**/
	"floor": function(places) {
		places = C_TEN ** BigInt(places || 0);
		return newFraction(ifloor(this["s"] * places * this["n"] / this["d"]) - (places * this["n"] % this["d"] > C_ZERO && this["s"] < C_ZERO ? C_ONE : C_ZERO), places);
	},
	/**
	* Rounds a rational numbers
	*
	* Ex: new Fraction('4.(3)').round() => (4 / 1)
	**/
	"round": function(places) {
		places = C_TEN ** BigInt(places || 0);
		return newFraction(ifloor(this["s"] * places * this["n"] / this["d"]) + this["s"] * ((this["s"] >= C_ZERO ? C_ONE : C_ZERO) + C_TWO * (places * this["n"] % this["d"]) > this["d"] ? C_ONE : C_ZERO), places);
	},
	/**
	* Rounds a rational number to a multiple of another rational number
	*
	* Ex: new Fraction('0.9').roundTo("1/8") => 7 / 8
	**/
	"roundTo": function(a, b) {
		parse(a, b);
		const n = this["n"] * P$1["d"];
		const d = this["d"] * P$1["n"];
		const r = n % d;
		let k = ifloor(n / d);
		if (r + r >= d) k++;
		return newFraction(this["s"] * k * P$1["n"], P$1["d"]);
	},
	/**
	* Check if two rational numbers are divisible
	*
	* Ex: new Fraction(19.6).divisible(1.5);
	*/
	"divisible": function(a, b) {
		parse(a, b);
		if (P$1["n"] === C_ZERO) return false;
		return this["n"] * P$1["d"] % (P$1["n"] * this["d"]) === C_ZERO;
	},
	/**
	* Returns a decimal representation of the fraction
	*
	* Ex: new Fraction("100.'91823'").valueOf() => 100.91823918239183
	**/
	"valueOf": function() {
		return Number(this["s"] * this["n"]) / Number(this["d"]);
	},
	/**
	* Creates a string representation of a fraction with all digits
	*
	* Ex: new Fraction("100.'91823'").toString() => "100.(91823)"
	**/
	"toString": function(dec = 15) {
		let N = this["n"];
		let D = this["d"];
		let cycLen = cycleLen(N, D);
		let cycOff = cycleStart(N, D, cycLen);
		let str = this["s"] < C_ZERO ? "-" : "";
		str += ifloor(N / D);
		N %= D;
		N *= C_TEN;
		if (N) str += ".";
		if (cycLen) {
			for (let i = cycOff; i--;) {
				str += ifloor(N / D);
				N %= D;
				N *= C_TEN;
			}
			str += "(";
			for (let i = cycLen; i--;) {
				str += ifloor(N / D);
				N %= D;
				N *= C_TEN;
			}
			str += ")";
		} else for (let i = dec; N && i--;) {
			str += ifloor(N / D);
			N %= D;
			N *= C_TEN;
		}
		return str;
	},
	/**
	* Returns a string-fraction representation of a Fraction object
	*
	* Ex: new Fraction("1.'3'").toFraction() => "4 1/3"
	**/
	"toFraction": function(showMixed = false) {
		let n = this["n"];
		let d = this["d"];
		let str = this["s"] < C_ZERO ? "-" : "";
		if (d === C_ONE) str += n;
		else {
			const whole = ifloor(n / d);
			if (showMixed && whole > C_ZERO) {
				str += whole;
				str += " ";
				n %= d;
			}
			str += n;
			str += "/";
			str += d;
		}
		return str;
	},
	/**
	* Returns a latex representation of a Fraction object
	*
	* Ex: new Fraction("1.'3'").toLatex() => "\frac{4}{3}"
	**/
	"toLatex": function(showMixed = false) {
		let n = this["n"];
		let d = this["d"];
		let str = this["s"] < C_ZERO ? "-" : "";
		if (d === C_ONE) str += n;
		else {
			const whole = ifloor(n / d);
			if (showMixed && whole > C_ZERO) {
				str += whole;
				n %= d;
			}
			str += "\\frac{";
			str += n;
			str += "}{";
			str += d;
			str += "}";
		}
		return str;
	},
	/**
	* Returns an array of continued fraction elements
	*
	* Ex: new Fraction("7/8").toContinued() => [0,1,7]
	*/
	"toContinued": function() {
		let a = this["n"];
		let b = this["d"];
		const res = [];
		while (b) {
			res.push(ifloor(a / b));
			const t = a % b;
			a = b;
			b = t;
		}
		return res;
	},
	"simplify": function(eps = .001) {
		const ieps = BigInt(Math.ceil(1 / eps));
		const thisABS = this["abs"]();
		const cont = thisABS["toContinued"]();
		for (let i = 1; i < cont.length; i++) {
			let s = newFraction(cont[i - 1], C_ONE);
			for (let k = i - 2; k >= 0; k--) s = s["inverse"]()["add"](cont[k]);
			let t = s["sub"](thisABS);
			if (t["n"] * ieps < t["d"]) return s["mul"](this["s"]);
		}
		return this;
	}
};
// ../../node_modules/.pnpm/@strudel+pattern@1.3.0/node_modules/@strudel/pattern/dist/index.mjs
var xt = "strudel.log";
var se$1 = 1e3;
var _t;
var vt;
function Bt(t, e = "cyclist") {
	typeof process < "u" && process.env.NODE_ENV === "development" && console.error(t), H(`[${e}] error: ${t.message}`);
}
function H(t, e, n = {}) {
	let r = performance.now();
	_t === t && r - vt < se$1 || (_t = t, vt = r, console.log(`%c${t}`, "background-color: black;color:white;border-radius:15px"), typeof document < "u" && typeof CustomEvent < "u" && document.dispatchEvent(new CustomEvent("strudel.log", { detail: {
		message: t,
		type: e,
		data: n
	} })));
}
H.key = xt;
var Dn$1 = (t) => /^[a-gA-G][#bsf]*[0-9]*$/.test(t);
var ct$1 = (t) => /^[a-gA-G][#bsf]*-?[0-9]*$/.test(t);
var oe$1 = (t) => {
	if (typeof t != "string") return [];
	const [e, n = "", r] = t.match(/^([a-gA-G])([#bsf]*)(-?[0-9]*)$/)?.slice(1) || [];
	return e ? [
		e,
		n,
		r ? Number(r) : void 0
	] : [];
};
var ie$1 = {
	c: 0,
	d: 2,
	e: 4,
	f: 5,
	g: 7,
	a: 9,
	b: 11
};
var ue$1 = {
	"#": 1,
	b: -1,
	s: 1,
	f: -1
};
var ce$1 = (t) => t?.split("").reduce((e, n) => e + ue$1[n], 0) || 0;
var $ = (t, e = 3) => {
	const [n, r, s = e] = oe$1(t);
	if (!n) throw new Error("not a note: \"" + t + "\"");
	const o = ie$1[n.toLowerCase()], i = ce$1(r);
	return (Number(s) + 1) * 12 + o + i;
};
var st = (t) => Math.pow(2, (t - 69) / 12) * 440;
var ae$1 = (t) => 12 * Math.log(t / 440) / Math.LN2 + 69;
var Qn$1 = (t, e) => {
	if (typeof t != "object") throw new Error("valueToMidi: expected object value");
	let { freq: n, note: r } = t;
	if (typeof n == "number") return ae$1(n);
	if (typeof r == "string") return $(r);
	if (typeof r == "number") return r;
	if (!e) throw new Error("valueToMidi: expected freq or note to be set");
	return e;
};
var $n$1 = (t, e) => (t - e) * 1e3;
var le$1 = [
	"C",
	"Db",
	"D",
	"Eb",
	"E",
	"F",
	"Gb",
	"G",
	"Ab",
	"A",
	"Bb",
	"B"
];
var Gn$1 = (t) => {
	const e = Math.floor(t / 12) - 1;
	return le$1[t % 12] + e;
};
var N = (t, e) => (t % e + e) % e;
var fe$1 = (t) => t.reduce((e, n) => e + n) / t.length;
function pe$1(t, e = 0) {
	return isNaN(Number(t)) ? (H(`"${t}" is not a number, falling back to ${e}`, "warning"), e) : t;
}
var Un$1 = (t, e) => N(Math.round(pe$1(t ?? 0, 0)), e);
var Kn$1 = (t) => {
	let { value: e, context: n } = t, r = e;
	if (typeof r == "object" && !Array.isArray(r) && (r = r.note || r.n || r.value, r === void 0)) throw new Error(`cannot find a playable note for ${JSON.stringify(e)}`);
	if (typeof r == "number" && n.type !== "frequency") r = st(t.value);
	else if (typeof r == "number" && n.type === "frequency") r = t.value;
	else if (typeof r != "string" || !ct$1(r)) throw new Error("not a note: " + JSON.stringify(r));
	return r;
};
var he$1 = (t) => {
	let { value: e, context: n } = typeof t == "object" ? t : {
		value: t,
		context: { type: "note" }
	};
	if (typeof e == "object") return e.freq ? e.freq : de$1(e.note ?? e.n ?? e.value);
	if (typeof e == "number" && n.type !== "frequency") e = st(e);
	else if (typeof e == "string" && ct$1(e)) e = st($(e));
	else if (typeof e != "number") throw new Error("not a note or frequency: " + e);
	return e;
};
var de$1 = (t) => he$1(t);
var Ot = (t, e) => t.slice(e).concat(t.slice(0, e));
var me$1 = (...t) => t.reduce((e, n) => (...r) => e(n(...r)), (e) => e);
var Xn$1 = (...t) => me$1(...t.reverse());
var G = (t) => t.filter((e) => e != null);
var E = (t) => [].concat(...t);
var D = (t) => t;
var Yn$1 = (t, e) => t;
var Z$1 = (t, e) => Array.from({ length: e - t + 1 }, (n, r) => r + t);
function y(t, e, n = t.length) {
	const r = function s(...o) {
		if (o.length >= n) return t.apply(this, o);
		{
			const i = function(...u) {
				return s.apply(this, o.concat(u));
			};
			return e && e(i, o), i;
		}
	};
	return e && e(r, []), r;
}
function Mt(t) {
	const e = Number(t);
	if (!isNaN(e)) return e;
	if (ct$1(t)) return $(t);
	throw new Error(`cannot parse as numeral: "${t}"`);
}
function Tt(t, e) {
	return (...n) => t(...n.map(e));
}
function J$1(t) {
	return Tt(t, Mt);
}
function ye$1(t) {
	const e = Number(t);
	if (!isNaN(e)) return e;
	const n = {
		pi: Math.PI,
		w: 1,
		h: .5,
		q: .25,
		e: .125,
		s: .0625,
		t: 1 / 3,
		f: .2,
		x: 1 / 6
	}[t];
	if (typeof n < "u") return n;
	throw new Error(`cannot parse as fractional: "${t}"`);
}
var Zn$1 = (t) => Tt(t, ye$1);
var Jt$1 = function(t, e) {
	return [e.slice(0, t), e.slice(t)];
};
var at$1 = (t, e, n) => e.map((r, s) => t(r, n[s]));
var we$1 = function(t) {
	const e = [];
	for (let n = 0; n < t.length - 1; ++n) e.push([t[n], t[n + 1]]);
	return e;
};
var ge$1 = (t, e, n) => Math.min(Math.max(t, e), n);
var be$1 = [
	"Do",
	"Reb",
	"Re",
	"Mib",
	"Mi",
	"Fa",
	"Solb",
	"Sol",
	"Lab",
	"La",
	"Sib",
	"Si"
];
var _e$1 = [
	"Sa",
	"Re",
	"Ga",
	"Ma",
	"Pa",
	"Dha",
	"Ni"
];
var ve$1 = [
	"C",
	"Db",
	"D",
	"Eb",
	"E",
	"F",
	"Gb",
	"G",
	"Ab",
	"A",
	"Hb",
	"H"
];
var qe$1 = [
	"Ni",
	"Pab",
	"Pa",
	"Voub",
	"Vou",
	"Ga",
	"Dib",
	"Di",
	"Keb",
	"Ke",
	"Zob",
	"Zo"
];
var ke$1 = [
	"I",
	"Ro",
	"Ha",
	"Ni",
	"Ho",
	"He",
	"To"
];
var Se$1 = [
	"C",
	"Db",
	"D",
	"Eb",
	"E",
	"F",
	"Gb",
	"G",
	"Ab",
	"A",
	"Bb",
	"B"
];
var tr$1 = (t, e = "letters") => {
	return (e === "solfeggio" ? be$1 : e === "indian" ? _e$1 : e === "german" ? ve$1 : e === "byzantine" ? qe$1 : e === "japanese" ? ke$1 : Se$1)[t % 12] + (Math.floor(t / 12) - 1);
};
function er$1(t) {
	var e = {};
	return t.filter(function(n) {
		return e.hasOwn(n) ? !1 : e[n] = !0;
	});
}
function nr$1(t) {
	return t.sort().filter(function(e, n, r) {
		return !n || e != r[n - 1];
	});
}
function Ae$1(t) {
	return t.sort((e, n) => e.compare(n)).filter(function(e, n, r) {
		return !n || e.ne(r[n - 1]);
	});
}
function Ce$1(t) {
	const e = new TextEncoder().encode(t);
	let n = "";
	const r = 32768;
	for (let s = 0; s < e.length; s += r) {
		const o = e.subarray(s, s + r);
		n += String.fromCharCode.apply(null, o);
	}
	return btoa(n);
}
function xe$1(t) {
	const e = new Uint8Array(atob(t).split("").map((r) => r.charCodeAt(0)));
	return new TextDecoder().decode(e);
}
function rr$1(t) {
	return encodeURIComponent(Ce$1(t));
}
function sr$1(t) {
	return xe$1(decodeURIComponent(t));
}
function Be$1(t, e) {
	return Array.isArray(t) ? t.map(e) : Object.fromEntries(Object.entries(t).map(([n, r], s) => [n, e(r, n, s)]));
}
function or$1(t, e) {
	return t / e;
}
var ir$1 = class {
	constructor({ getTargetClockTime: e = Oe$1, weight: n = 16, offsetDelta: r = .005, checkAfterTime: s = 2, resetAfterTime: o = 8 }) {
		this.offsetTime, this.timeAtPrevOffsetSample, this.prevOffsetTimes = [], this.getTargetClockTime = e, this.weight = n, this.offsetDelta = r, this.checkAfterTime = s, this.resetAfterTime = o, this.reset = () => {
			this.prevOffsetTimes = [], this.offsetTime = null, this.timeAtPrevOffsetSample = null;
		};
	}
	calculateOffset(e) {
		const n = this.getTargetClockTime(), r = n - this.timeAtPrevOffsetSample, s = n - e;
		if (r > this.resetAfterTime && this.reset(), this.offsetTime ??= s, this.prevOffsetTimes.push(s), this.prevOffsetTimes.length > this.weight && this.prevOffsetTimes.shift(), this.timeAtPrevOffsetSample == null || r > this.checkAfterTime) {
			this.timeAtPrevOffsetSample = n;
			const o = fe$1(this.prevOffsetTimes);
			Math.abs(o - this.offsetTime) > this.offsetDelta && (this.offsetTime = o);
		}
		return this.offsetTime;
	}
	calculateTimestamp(e, n) {
		return this.calculateOffset(e) + n;
	}
};
function ur$1() {
	return performance.now() * .001;
}
function Oe$1() {
	return Date.now() * .001;
}
var Me$1 = /* @__PURE__ */ new Map([
	["control", "Control"],
	["ctrl", "Control"],
	["alt", "Alt"],
	["shift", "Shift"],
	["down", "ArrowDown"],
	["up", "ArrowUp"],
	["left", "ArrowLeft"],
	["right", "ArrowRight"]
]);
var V$2;
function Te$1() {
	return V$2 ?? (V$2 = {}, typeof window < "u" && (window.addEventListener("keydown", (t) => {
		V$2[t.key] = !0;
	}), window.addEventListener("keyup", (t) => {
		V$2[t.key] = !1;
	}))), { ...V$2 };
}
function Nt$1(t, e = !1) {
	return typeof t == "object" ? e ? JSON.stringify(t).slice(1, -1).replaceAll("\"", "").replaceAll(",", " ") : JSON.stringify(t) : t;
}
Fraction.prototype.sam = function() {
	return this.floor();
};
Fraction.prototype.nextSam = function() {
	return this.sam().add(1);
};
Fraction.prototype.wholeCycle = function() {
	return new g(this.sam(), this.nextSam());
};
Fraction.prototype.cyclePos = function() {
	return this.sub(this.sam());
};
Fraction.prototype.lt = function(t) {
	return this.compare(t) < 0;
};
Fraction.prototype.gt = function(t) {
	return this.compare(t) > 0;
};
Fraction.prototype.lte = function(t) {
	return this.compare(t) <= 0;
};
Fraction.prototype.gte = function(t) {
	return this.compare(t) >= 0;
};
Fraction.prototype.eq = function(t) {
	return this.compare(t) == 0;
};
Fraction.prototype.ne = function(t) {
	return this.compare(t) != 0;
};
Fraction.prototype.max = function(t) {
	return this.gt(t) ? this : t;
};
Fraction.prototype.maximum = function(...t) {
	return t = t.map((e) => new Fraction(e)), t.reduce((e, n) => n.max(e), this);
};
Fraction.prototype.min = function(t) {
	return this.lt(t) ? this : t;
};
Fraction.prototype.mulmaybe = function(t) {
	return t !== void 0 ? this.mul(t) : void 0;
};
Fraction.prototype.divmaybe = function(t) {
	return t !== void 0 ? this.div(t) : void 0;
};
Fraction.prototype.addmaybe = function(t) {
	return t !== void 0 ? this.add(t) : void 0;
};
Fraction.prototype.submaybe = function(t) {
	return t !== void 0 ? this.sub(t) : void 0;
};
Fraction.prototype.show = function() {
	return this.s * this.n + "/" + this.d;
};
Fraction.prototype.or = function(t) {
	return this.eq(0) ? t : this;
};
var h = (t) => Fraction(t);
var Je$1 = (...t) => {
	if (t = G(t), t.length !== 0) return t.reduce((e, n) => e.gcd(n), h(1));
};
var F = (...t) => {
	if (t = G(t), t.length === 0) return;
	const e = t.pop();
	return t.reduce((n, r) => n === void 0 || r === void 0 ? void 0 : n.lcm(r), e);
};
var Ne$1 = (t) => t instanceof Fraction;
h._original = Fraction;
var g = class g {
	constructor(e, n) {
		this.begin = h(e), this.end = h(n);
	}
	get spanCycles() {
		const e = [];
		var n = this.begin;
		const r = this.end, s = r.sam();
		if (n.equals(r)) return [new g(n, r)];
		for (; r.gt(n);) {
			if (n.sam().equals(s)) {
				e.push(new g(n, this.end));
				break;
			}
			const o = n.nextSam();
			e.push(new g(n, o)), n = o;
		}
		return e;
	}
	get duration() {
		return this.end.sub(this.begin);
	}
	cycleArc() {
		const e = this.begin.cyclePos(), n = e.add(this.duration);
		return new g(e, n);
	}
	withTime(e) {
		return new g(e(this.begin), e(this.end));
	}
	withEnd(e) {
		return new g(this.begin, e(this.end));
	}
	withCycle(e) {
		const n = this.begin.sam(), r = n.add(e(this.begin.sub(n))), s = n.add(e(this.end.sub(n)));
		return new g(r, s);
	}
	intersection(e) {
		const n = this.begin.max(e.begin), r = this.end.min(e.end);
		if (!n.gt(r) && !(n.equals(r) && (n.equals(this.end) && this.begin.lt(this.end) || n.equals(e.end) && e.begin.lt(e.end)))) return new g(n, r);
	}
	intersection_e(e) {
		const n = this.intersection(e);
		if (n == null) throw "TimeSpans do not intersect";
		return n;
	}
	midpoint() {
		return this.begin.add(this.duration.div(h(2)));
	}
	equals(e) {
		return this.begin.equals(e.begin) && this.end.equals(e.end);
	}
	show() {
		return this.begin.show() + " → " + this.end.show();
	}
};
var w = class w {
	/**
	* Create a hap. Create a hap. Haps and patterns are considered immutable, but you can create a new pattern with modified haps with functions like {@link Pattern#withHaps} and {@link Pattern#withValue}.
	*
	* @param {TimeSpan | undefined} whole timespan. If the event represents a continuously changing value
	* then the whole will be returned as None, in which case the given value will have been sampled from
	* the the start of the `part` timespan.
	* @param {TimeSpan} part of the timespan. May never extend outside of the `whole`.
	* @param {function(State):* | *} value active during the timespan `part`. Must be a function if `stateful` is set to `true`.
	* @param {object} [context={}] - The context is to store metadata. When two patterns are combined, their context objects are merged.
	* @param {Array<{ start: number, end: number }>} [context.locations] - list of source code locations causing the event
	* @param {string[]} [context.tags] Metadata about the Hap
	* @param {boolean} [stateful=false] - (experimental) if true the value depends on the state.
	*
	* @example
	* // Keep only haps whose full `whole` timespan is at least half a cycle long
	* s("bd, sd*2, hh*4")
	* .filterHaps((hap) => hap.whole !== undefined && hap.whole.duration >= 0.5);
	*
	* @example
	* // Keep only haps that begin within the first half of a cycle
	* note("c3 d3 e3 f3")
	* .filterHaps((hap) => hap.part.begin < 0.5);
	*/
	constructor(e, n, r, s = {}, o = !1) {
		this.whole = e, this.part = n, this.value = r, this.context = s, this.stateful = o, o && console.assert(typeof this.value == "function", "Stateful values must be functions");
	}
	get duration() {
		let e;
		return typeof this.value?.duration == "number" ? e = h(this.value.duration) : e = this.whole.end.sub(this.whole.begin), typeof this.value?.clip == "number" ? e.mul(this.value.clip) : e;
	}
	get endClipped() {
		return this.whole.begin.add(this.duration);
	}
	isActive(e) {
		return this.whole.begin <= e && this.endClipped >= e;
	}
	isInPast(e) {
		return e > this.endClipped;
	}
	isInNearPast(e, n) {
		return n - e <= this.endClipped;
	}
	isInFuture(e) {
		return e < this.whole.begin;
	}
	isInNearFuture(e, n) {
		return n < this.whole.begin && n > this.whole.begin - e;
	}
	isWithinTime(e, n) {
		return this.whole.begin <= n && this.endClipped >= e;
	}
	wholeOrPart() {
		return this.whole ? this.whole : this.part;
	}
	withSpan(e) {
		const n = this.whole ? e(this.whole) : void 0;
		return new w(n, e(this.part), this.value, this.context);
	}
	withValue(e) {
		return new w(this.whole, this.part, e(this.value), this.context);
	}
	hasOnset() {
		return this.whole != null && this.whole.begin.equals(this.part.begin);
	}
	hasTag(e) {
		return this.context.tags?.includes(e);
	}
	resolveState(e) {
		if (this.stateful && this.hasOnset()) {
			console.log("stateful");
			const [r, s] = (0, this.value)(e);
			return [r, new w(this.whole, this.part, s, this.context, !1)];
		}
		return [e, this];
	}
	spanEquals(e) {
		return this.whole == null && e.whole == null || this.whole.equals(e.whole);
	}
	equals(e) {
		return this.spanEquals(e) && this.part.equals(e.part) && this.value === e.value;
	}
	show(e = !1) {
		const n = typeof this.value == "object" ? e ? JSON.stringify(this.value).slice(1, -1).replaceAll("\"", "").replaceAll(",", " ") : JSON.stringify(this.value) : this.value;
		var r = "";
		if (this.whole == null) r = "~" + this.part.show;
		else {
			var s = this.whole.begin.equals(this.part.begin) && this.whole.end.equals(this.part.end);
			this.whole.begin.equals(this.part.begin) || (r = this.whole.begin.show() + " ⇜ "), s || (r += "("), r += this.part.show(), s || (r += ")"), this.whole.end.equals(this.part.end) || (r += " ⇝ " + this.whole.end.show());
		}
		return "[ " + r + " | " + n + " ]";
	}
	showWhole(e = !1) {
		return `${this.whole == null ? "~" : this.whole.show()}: ${Nt$1(this.value, e)}`;
	}
	combineContext(e) {
		const n = this;
		return {
			...n.context,
			...e.context,
			locations: (n.context.locations || []).concat(e.context.locations || [])
		};
	}
	setContext(e) {
		return new w(this.whole, this.part, this.value, e);
	}
	withContext(e) {
		return new w(this.whole, this.part, this.value, e(this.context));
	}
	ensureObjectValue() {
		if (typeof this.value != "object") throw new Error(`expected hap.value to be an object, but got "${this.value}". Hint: append .note() or .s() to the end`, "error");
	}
};
var W$2 = class W$2 {
	constructor(e, n = {}) {
		this.span = e, this.controls = n;
	}
	setSpan(e) {
		return new W$2(e, this.controls);
	}
	withSpan(e) {
		return this.setSpan(e(this.span));
	}
	setControls(e) {
		return new W$2(this.span, {
			...this.controls,
			...e
		});
	}
};
function ze$1(t, e, n) {
	if (e?.value !== void 0 && Object.keys(e).length === 1) return H("[warn]: Can't do arithmetic on control pattern."), t;
	const r = Object.keys(t).filter((s) => Object.keys(e).includes(s));
	return Object.assign({}, t, e, Object.fromEntries(r.map((s) => [s, n(t[s], e[s])])));
}
y((t, e) => t * e);
y((t, e) => e.map(t));
function Le$1(t, e = 60) {
	let n = 0, r = h(0), s = [""], o = "";
	for (; s[0].length < e;) {
		const i = t.queryArc(n, n + 1), c = Je$1(...i.filter((d) => d.hasOnset()).map((d) => d.duration)), l = c.inverse();
		s = s.map((d) => d + "|"), o += "|";
		for (let d = 0; d < l; d++) {
			const [m, _] = [r, r.add(c)], k = i.filter((x) => x.whole.begin.lte(m) && x.whole.end.gte(_)), v = k.length - s.length;
			v > 0 && (s = s.concat(Array(v).fill(o))), s = s.map((x, nt) => {
				const rt = k[nt];
				if (rt) return x + (rt.whole.begin.eq(m) ? "" + rt.value : "-");
				return x + ".";
			}), o += ".", r = r.add(c);
		}
		n++;
	}
	return s.join(`
`);
}
var Pe$1 = {};
var ot$1;
var z$1 = !0;
var cr$1 = function(t) {
	z$1 = !!t;
};
var ar$1 = (t) => ot$1 = t;
var f = class f {
	/**
	* Create a pattern. As an end user, you will most likely not create a Pattern directly.
	*
	* @param {Function} query - The function that maps a `State` to an array of `Hap`.
	* @param {number | undefined} [steps=undefined]
	* @noAutocomplete
	*/
	constructor(e, n = void 0) {
		this.query = e, this._Pattern = !0, this._steps = n;
	}
	get _steps() {
		return this.__steps;
	}
	set _steps(e) {
		this.__steps = e === void 0 ? void 0 : h(e);
	}
	_processParts() {
		return this.withHap((e) => e.withContext((n) => ({
			...n,
			processParts: !0
		})));
	}
	setSteps(e) {
		return this._steps = e, this;
	}
	withSteps(e) {
		return z$1 ? new f(this.query, this._steps === void 0 ? void 0 : e(this._steps)) : this;
	}
	get hasSteps() {
		return this._steps !== void 0;
	}
	/**
	* Returns a new pattern, with the function applied to the value of
	* each {@link Hap}. It has the alias `fmap`.
	* @tags functional
	* @synonyms fmap
	* @param {Function} func to to apply to the value
	* @returns {Pattern}
	* @example
	* "0 1 2".withValue(v => v + 10).log()
	*/
	withValue(e) {
		const n = new f((r) => this.query(r).map((s) => s.withValue(e)));
		return n._steps = this._steps, n;
	}
	withState(e) {
		return new f((n) => this.query(e(n)));
	}
	fmap(e) {
		return this.withValue(e);
	}
	/**
	* Assumes 'this' is a pattern of functions, and given a function to
	* resolve wholes, applies a given pattern of values to that
	* pattern of functions.
	* @tags functional
	* @param {Function} whole_func
	* @param {Function} pat_val
	* @noAutocomplete
	* @returns {Pattern}
	*/
	appWhole(e, n) {
		const r = this, s = function(o) {
			const i = r.query(o), u = n.query(o), c = function(l, d) {
				const m = l.part.intersection(d.part);
				if (m != null) return new w(e(l.whole, d.whole), m, l.value(d.value), d.combineContext(l));
			};
			return E(i.map((l) => G(u.map((d) => c(l, d)))));
		};
		return new f(s);
	}
	/**
	* When this method is called on a pattern of functions, it matches its haps
	* with those in the given pattern of values.  A new pattern is returned, with
	* each matching value applied to the corresponding function.
	*
	* In this `_appBoth` variant, where timespans of the function and value haps
	* are not the same but do intersect, the resulting hap has a timespan of the
	* intersection. This applies to both the part and the whole timespan.
	* @tags functional
	* @param {Pattern} pat_val
	* @noAutocomplete
	* @returns {Pattern}
	*/
	appBoth(e) {
		const n = this, r = function(o, i) {
			if (!(o == null || i == null)) return o.intersection_e(i);
		}, s = n.appWhole(r, e);
		return z$1 && (s._steps = F(e._steps, n._steps)), s;
	}
	/**
	* As with `appBoth`, but the `whole` timespan is not the intersection,
	* but the timespan from the function of patterns that this method is called
	* on. In practice, this means that the pattern structure, including onsets,
	* are preserved from the pattern of functions (often referred to as the left
	* hand or inner pattern).
	* @tags functional
	* @param {Pattern} pat_val
	* @noAutocomplete
	* @returns {Pattern}
	*/
	appLeft(e) {
		const n = this, r = function(o) {
			const i = [];
			for (const u of n.query(o)) {
				const c = e.query(o.setSpan(u.wholeOrPart()));
				for (const l of c) {
					const d = u.whole, m = u.part.intersection(l.part);
					if (m) {
						const v = new w(d, m, u.value(l.value), l.combineContext(u));
						i.push(v);
					}
				}
			}
			return i;
		}, s = new f(r);
		return s._steps = this._steps, s;
	}
	/**
	* As with `appLeft`, but `whole` timespans are instead taken from the
	* pattern of values, i.e. structure is preserved from the right hand/outer
	* pattern.
	* @tags functional
	* @param {Pattern} pat_val
	* @noAutocomplete
	* @returns {Pattern}
	*/
	appRight(e) {
		const n = this, r = function(o) {
			const i = [];
			for (const u of e.query(o)) {
				const c = n.query(o.setSpan(u.wholeOrPart()));
				for (const l of c) {
					const d = u.whole, m = l.part.intersection(u.part);
					if (m) {
						const v = new w(d, m, l.value(u.value), u.combineContext(l));
						i.push(v);
					}
				}
			}
			return i;
		}, s = new f(r);
		return s._steps = e._steps, s;
	}
	bindWhole(e, n) {
		const r = this, s = function(o) {
			const i = function(c, l) {
				return new w(e(c.whole, l.whole), l.part, l.value, Object.assign({}, c.context, l.context, { locations: (c.context.locations || []).concat(l.context.locations || []) }));
			}, u = function(c) {
				return n(c.value).query(o.setSpan(c.part)).map((l) => i(c, l));
			};
			return E(r.query(o).map((c) => u(c)));
		};
		return new f(s);
	}
	bind(e) {
		const n = function(r, s) {
			if (!(r == null || s == null)) return r.intersection_e(s);
		};
		return this.bindWhole(n, e);
	}
	join() {
		return this.bind(D);
	}
	outerBind(e) {
		return this.bindWhole((n) => n, e).setSteps(this._steps);
	}
	outerJoin() {
		return this.outerBind(D);
	}
	innerBind(e) {
		return this.bindWhole((n, r) => r, e);
	}
	innerJoin() {
		return this.innerBind(D);
	}
	resetJoin(e = !1) {
		const n = this;
		return new f((r) => n.discreteOnly().query(r).map((s) => s.value.late(e ? s.whole.begin : s.whole.begin.cyclePos()).query(r).map((o) => new w(o.whole ? o.whole.intersection(s.whole) : void 0, o.part.intersection(s.part), o.value).setContext(s.combineContext(o))).filter((o) => o.part)).flat());
	}
	restartJoin() {
		return this.resetJoin(!0);
	}
	squeezeJoin() {
		const e = this;
		function n(r) {
			const s = e.discreteOnly().query(r);
			function o(u) {
				const l = u.value._focusSpan(u.wholeOrPart()).query(r.setSpan(u.part));
				function d(m, _) {
					let k;
					if (_.whole && m.whole && (k = _.whole.intersection(m.whole), !k)) return;
					const v = _.part.intersection(m.part);
					if (!v) return;
					const x = _.combineContext(m);
					return new w(k, v, _.value, x);
				}
				return l.map((m) => d(u, m));
			}
			return E(s.map(o)).filter((u) => u);
		}
		return new f(n);
	}
	squeezeBind(e) {
		return this.fmap(e).squeezeJoin();
	}
	polyJoin = function() {
		const e = this;
		return e.fmap((n) => n.extend(e._steps.div(n._steps))).outerJoin();
	};
	polyBind(e) {
		return this.fmap(e).polyJoin();
	}
	/**
	* Query {@link Hap}s inside the given time span.
	*
	* @tags internals
	* @param {Fraction | number} begin from time
	* @param {Fraction | number} end to time
	* @param {object} [controls]
	* @returns {Hap[]}
	* @example
	* const pattern = sequence('a', ['b', 'c'])
	* const haps = pattern.queryArc(0, 1)
	* console.log(haps)
	* silence
	* @noAutocomplete
	*/
	queryArc(e, n, r = {}) {
		if (r.propagateExceptions) return this.query(new W$2(new g(e, n), r));
		try {
			return this.query(new W$2(new g(e, n), r));
		} catch (s) {
			return Bt(s, "query"), [];
		}
	}
	/**
	* Returns a new pattern, with queries split at cycle boundaries. This makes
	* some calculations easier to express, as all haps are then constrained to
	* happen within a cycle.
	* @tags internals
	* @returns {Pattern}
	* @noAutocomplete
	*/
	splitQueries() {
		const e = this, n = (r) => E(r.span.spanCycles.map((s) => e.query(r.setSpan(s))));
		return new f(n);
	}
	/**
	* Returns a new pattern, where the given function is applied to the query
	* timespan before passing it to the original pattern.
	* @tags internals
	* @param {function(TimeSpan):TimeSpan} func the function to apply
	* @returns {Pattern}
	* @noAutocomplete
	*/
	withQuerySpan(e) {
		return new f((n) => this.query(n.withSpan(e)));
	}
	withQuerySpanMaybe(e) {
		const n = this;
		return new f((r) => {
			const s = r.withSpan(e);
			return s.span ? n.query(s) : [];
		});
	}
	/**
	* As with `withQuerySpan`, but the function is applied to both the
	* begin and end time of the query timespan.
	* @tags internals
	* @param {Function} func the function to apply
	* @returns {Pattern}
	* @noAutocomplete
	*/
	withQueryTime(e) {
		return new f((n) => this.query(n.withSpan((r) => r.withTime(e))));
	}
	/**
	* Similar to {@link Pattern#withQuerySpan}, but the function is applied to the timespans
	* of all {@link Hap}s returned by pattern queries (both `part` timespans, and where
	* present, `whole` timespans).
	* @tags internals
	* @param {function(TimeSpan):TimeSpan} func
	* @returns {Pattern}
	* @noAutocomplete
	*/
	withHapSpan(e) {
		return new f((n) => this.query(n).map((r) => r.withSpan(e)));
	}
	/**
	* As with {@link Pattern#withHapSpan}, but the function is applied to both the
	* begin and end time of the {@link Hap} timespans.
	* @tags internals
	* @param {function(TimeSpan):TimeSpan} func the function to apply
	* @returns {Pattern}
	* @noAutocomplete
	*/
	withHapTime(e) {
		return this.withHapSpan((n) => n.withTime(e));
	}
	/**
	* Returns a new pattern with the given function applied to the list of {@link Hap}s returned by every query.
	*
	* As an end user, you will most likely not need to use this; look at {@link Pattern#withContext}, {@link Pattern#withHapSpan}, etc. instead.
	* @tags internals
	* @param {Function} func
	* @returns {Pattern}
	* @noAutocomplete
	* @example
	* note("[a b, c d] a b c d").s("gm_piano").withHaps(x=>{
	*   if (x.length > 1) {
	*     x = x.map(hap => hap.withValue(val => {
	*       return {
	*         n: 1,
	*         // select gm_piano:1 sample
	*         ...val
	*       }
	*     }));
	*   }
	*   return x
	* })
	*/
	withHaps(e) {
		const n = new f((r) => e(this.query(r), r));
		return n._steps = this._steps, n;
	}
	/**
	* As with {@link Pattern#withHaps}, but applies the function to every {@link Hap}, rather than every list of haps.
	*
	* As an end user, you will most likely not need to use this; look at {@link Pattern#withContext}, {@link Pattern#withHapSpan}, etc. instead.
	* @tags internals
	* @param {Function} func
	* @returns {Pattern}
	* @noAutocomplete
	* @example
	* note("c a f e").withHap(x=>{
	*   if (x.value.note == 'c') {
	*     x.value.s = 'gm_piano'
	*   }
	*   else {
	*     x.value.s = 'gm_piano'
	*     x.value.n = 2
	*   }
	*   return x
	* })
	*/
	withHap(e) {
		return this.withHaps((n) => n.map(e));
	}
	/**
	* Returns a new pattern with the context field set to every {@link Hap} set to the given value.
	* @tags internals
	* @param {*} context
	* @returns {Pattern}
	* @noAutocomplete
	*/
	setContext(e) {
		return this.withHap((n) => n.setContext(e));
	}
	/**
	* Returns a new pattern with the given function applied to the context field of every {@link Hap}.
	* @tags internals
	* @param {Function} func
	* @returns {Pattern}
	* @noAutocomplete
	*/
	withContext(e) {
		const n = this.withHap((r) => r.setContext(e(r.context)));
		return this.__pure !== void 0 && (n.__pure = this.__pure, n.__pure_loc = this.__pure_loc), n;
	}
	/**
	* Returns a new pattern with the `context` field of every {@link Hap} set to an empty object.
	* @tags internals
	* @returns {Pattern}
	* @noAutocomplete
	*/
	stripContext() {
		return this.withHap((e) => e.setContext({}));
	}
	/**
	* Returns a new pattern with the given location information added to the
	* context of every {@link Hap}.
	* @tags internals
	* @param {number} start start offset
	* @param {number} end end offset
	* @returns {Pattern}
	* @noAutocomplete
	*/
	withLoc(e, n) {
		const r = {
			start: e,
			end: n
		}, s = this.withContext((o) => {
			const i = (o.locations || []).concat([r]);
			return {
				...o,
				locations: i
			};
		});
		return this.__pure && (s.__pure = this.__pure, s.__pure_loc = r), s;
	}
	/**
	* Returns a new Pattern, which only returns {@link Hap}s that meet the given test.
	* @tags internals
	* @param {function(Hap):boolean} hap_test - a function which returns false for {@link Hap}s to be removed from the pattern
	* @returns {Pattern}
	* @example
	* s("bd*8").velocity(rand).filterHaps((h) => (h.whole.begin % 1) < h.value.velocity)
	*/
	filterHaps(e) {
		return new f((n) => this.query(n).filter(e));
	}
	/**
	* As with {@link Pattern#filterHaps}, but the function is applied to values
	* inside haps.
	* @tags internals
	* @param {Function} value_test
	* @returns {Pattern}
	* @example
	* const drums = s("bd sd bd sd")
	* kick: drums.filterValues((v) => v.s === 'bd').duck(2)
	* snare: drums.filterValues((v) => v.s === 'sd')
	* bass: s("saw!4").note("G#1").lpf(80).lpenv(4).orbit(2)
	*/
	filterValues(e) {
		return new f((n) => this.query(n).filter((r) => e(r.value))).setSteps(this._steps);
	}
	/**
	* Returns a new pattern, with haps containing undefined values removed from
	* query results.
	* @tags internals
	* @returns {Pattern}
	* @noAutocomplete
	*/
	removeUndefineds() {
		return this.filterValues((e) => e != null);
	}
	/**
	* Returns a new pattern, with all {@link Hap}s without onsets filtered out.
	*
	* A hap with an onset is one with a `whole` timespan that begins at the same time
	* as its `part` timespan.
	* @tags internals
	* @returns {Pattern}
	* @noAutocomplete
	*/
	onsetsOnly() {
		return this.filterHaps((e) => e.hasOnset());
	}
	/**
	* Returns a new pattern, with 'continuous' {@link Hap}s (those without 'whole'
	* timespans) removed from query results.
	* @tags internals
	* @returns {Pattern}
	* @noAutocomplete
	*/
	discreteOnly() {
		return this.filterHaps((e) => e.whole);
	}
	/**
	* Combines adjacent {@link Hap}s with the same value and whole.  Only
	* intended for use in tests.
	* @tags internals
	* @noAutocomplete
	* @returns {Pattern}
	*/
	defragmentHaps() {
		return this.discreteOnly().withHaps((n) => {
			const r = [];
			for (var s = 0; s < n.length; ++s) {
				for (var o = !0, i = n[s]; o;) {
					const l = JSON.stringify(n[s].value);
					for (var u = !1, c = s + 1; c < n.length; c++) {
						const d = n[c];
						if (i.whole.equals(d.whole)) {
							if (i.part.begin.eq(d.part.end)) {
								if (l === JSON.stringify(d.value)) {
									i = new w(i.whole, new g(d.part.begin, i.part.end), i.value), n.splice(c, 1), u = !0;
									break;
								}
							} else if (d.part.begin.eq(i.part.end) && l == JSON.stringify(d.value)) {
								i = new w(i.whole, new g(i.part.begin, d.part.end), i.value), n.splice(c, 1), u = !0;
								break;
							}
						}
					}
					o = u;
				}
				r.push(i);
			}
			return r;
		});
	}
	/**
	* Queries the pattern for the first cycle, returning {@link Hap}s. Mainly of use when
	* debugging a pattern.
	* @tags internals
	* @param {boolean} with_context - set to true, otherwise the context field
	* will be stripped from the resulting haps.
	* @returns {Hap[]}
	* @noAutocomplete
	*/
	firstCycle(e = !1) {
		var n = this;
		return e || (n = n.stripContext()), n.query(new W$2(new g(h(0), h(1))));
	}
	/**
	* Accessor for a list of values returned by querying the first cycle.
	* @tags internals
	* @noAutocomplete
	* @returns {number[]}
	*/
	get firstCycleValues() {
		return this.firstCycle().map((e) => e.value);
	}
	/**
	* More human-readable version of the `firstCycleValues` accessor.
	* @tags internals
	* @noAutocomplete
	* @returns {string[]}
	*/
	get showFirstCycle() {
		return this.firstCycle().map((e) => `${e.value}: ${e.whole.begin.toFraction()} - ${e.whole.end.toFraction()}`);
	}
	/**
	* Returns a new pattern, which returns {@link Hap}s sorted in temporal order. Mainly
	* of use when comparing two patterns for equality, in tests.
	* @tags internals
	* @returns {Pattern}
	* @noAutocomplete
	*/
	sortHapsByPart() {
		return this.withHaps((e) => e.sort((n, r) => n.part.begin.sub(r.part.begin).or(n.part.end.sub(r.part.end)).or(n.whole.begin.sub(r.whole.begin).or(n.whole.end.sub(r.whole.end)))));
	}
	/**
	* Creates a new pattern with all values parsed as numerals.
	* @returns {Pattern}
	* @tags internals
	*/
	asNumber() {
		return this.fmap(Mt);
	}
	_opIn(e, n) {
		return this.fmap(n).appLeft(p(e));
	}
	_opOut(e, n) {
		return this.fmap(n).appRight(p(e));
	}
	_opMix(e, n) {
		return this.fmap(n).appBoth(p(e));
	}
	_opSqueeze(e, n) {
		const r = p(e);
		return this.fmap((s) => r.fmap((o) => n(s)(o))).squeezeJoin();
	}
	_opSqueezeOut(e, n) {
		const r = this;
		return p(e).fmap((o) => r.fmap((i) => n(i)(o))).squeezeJoin();
	}
	_opReset(e, n) {
		return p(e).fmap((s) => this.fmap((o) => n(o)(s))).resetJoin();
	}
	_opRestart(e, n) {
		return p(e).fmap((s) => this.fmap((o) => n(o)(s))).restartJoin();
	}
	_opPoly(e, n) {
		const r = p(e);
		return this.fmap((s) => r.fmap((o) => n(o)(s))).polyJoin();
	}
	/**
	* Layers the result of the given function(s). Like `superimpose`, but without the original pattern:
	* @param {...any} funcs
	* @name layer
	* @tags combiners
	* @memberof Pattern.prototype
	* @returns {Pattern}
	* @example
	* "<0 2 4 6 ~ 4 ~ 2 0!3 ~!5>*8"
	*   .layer(x=>x.add("0,2"))
	*   .scale('C minor').note()
	*/
	layer(...e) {
		return A(...e.map((n) => n(this)));
	}
	/**
	* Superimposes the result of the given function(s) on top of the original pattern:
	* @param {...any} funcs
	* @name superimpose
	* @tags combiners
	* @memberof Pattern.prototype
	* @returns {Pattern}
	* @example
	* "<0 2 4 6 ~ 4 ~ 2 0!3 ~!5>*8"
	*   .superimpose(x=>x.add(2))
	*   .scale('C minor').note()
	*/
	superimpose(...e) {
		return this.stack(...e.map((n) => n(this)));
	}
	stack(...e) {
		return A(this, ...e);
	}
	stackLeft(...e) {
		return Lt$1(this, ...e);
	}
	stackRight(...e) {
		return Pt(this, ...e);
	}
	stackCenter(...e) {
		return Et(this, ...e);
	}
	stackCentre(...e) {
		return Rt$1(this, ...e);
	}
	stackRepeat(...e) {
		return Ie$1(this, ...e);
	}
	sequence(...e) {
		return P(this, ...e);
	}
	seq(...e) {
		return P(this, ...e);
	}
	cat(...e) {
		return Y(this, ...e);
	}
	fastcat(...e) {
		return O(this, ...e);
	}
	slowcat(...e) {
		return j$1(this, ...e);
	}
	/**
	* Attaches a function that is called for each hap onset.
	* @param {Function} onSchedule
	* @param {boolean} [dominant]
	* @name onSchedule
	* @memberof Pattern.prototype
	* @returns {Pattern}
	* @example
	* s("bd sd").onSchedule((hap, time, cps) => {
	*   console.log('hap scheduled', time, cps);
	* })
	*/
	onSchedule(e, n = !0) {
		return this.withHap((r) => r.setContext({
			...r.context,
			onSchedule: (s, o, i) => {
				r.context.onSchedule?.(s, o, i), e(s, o, i);
			},
			dominantSchedule: r.context.dominantSchedule || n
		}));
	}
	/**
	* Writes the content of the current event to the console (visible in the side menu).
	* @param {Function} [func]
	* @param {Function} [getData]
	* @tags visualization
	* @name log
	* @memberof Pattern.prototype
	* @returns {Pattern}
	* @example
	* s("bd sd").log()
	*/
	log(e = (r) => `[hap] ${r.showWhole(!0)}`, n = (r) => ({ hap: r })) {
		return this.onSchedule((...r) => {
			H(e(...r), void 0, n(...r));
		}, !1);
	}
	/**
	* A simplified version of `log` which writes all "values" (various configurable parameters)
	* within the event to the console (visible in the side menu).
	* @param {Function} func
	* @tags visualization
	* @name logValues
	* @memberof Pattern.prototype
	* @returns {Pattern}
	* @example
	* s("bd sd").gain("0.25 0.5 1").n("2 1 0").logValues()
	*/
	logValues(e = (n) => `[hap] ${Nt$1(n, !0)}`) {
		return this.log((n) => e(n.value));
	}
	drawLine() {
		return console.log(Le$1(this)), this;
	}
	unjoin(e, n = D) {
		return e.withHap((r) => r.withValue((s) => s ? n(this.ribbon(r.whole.begin, r.whole.duration)) : this));
	}
	/**
	* Breaks a pattern into pieces according to the structure of a given pattern.
	* True values in the given pattern cause the corresponding subcycle of the
	* source pattern to be looped, and for an (optional) given function to be
	* applied. False values result in the corresponding part of the source pattern
	* to be played unchanged.
	* @param {Pattern} pieces
	* @param {Pattern} func
	* @tags temporal
	* @name into
	* @memberof Pattern.prototype
	* @returns {Pattern}
	* @example
	* sound("bd sd ht lt").into("1 0", hurry(2))
	*/
	into(e, n) {
		return this.unjoin(e, n).innerJoin();
	}
};
function Ee$1(t, e) {
	let n = [];
	return e.forEach((r) => {
		const s = n.findIndex(([o]) => t(r, o));
		s === -1 ? n.push([r]) : n[s].push(r);
	}), n;
}
var Re$1 = (t, e) => t.spanEquals(e);
f.prototype.collect = function() {
	return this.withHaps((t) => Ee$1(Re$1, t).map((e) => new w(e[0].whole, e[0].part, e, {})));
};
var lr$1 = a("arpWith", (t, e) => e.collect().fmap((n) => p(t(n))).innerJoin().withHap((n) => new w(n.whole, n.part, n.value.value, n.combineContext(n.value))));
var fr$1 = a("arp", (t, e) => e.arpWith((n) => p(t).fmap((r) => n[N(r, n.length)])), !1);
function X$1(t) {
	return !Array.isArray(t) && typeof t == "object" && !Ne$1(t);
}
function We$1(t, e, n) {
	return X$1(t) || X$1(e) ? (X$1(t) || (t = { value: t }), X$1(e) || (e = { value: e }), ze$1(t, e, n)) : n(t, e);
}
var He$1 = {
	/**
	* When called on a pattern `a`, with a input pattern `b` (`a.set(b)`),
	* combines `a` and `b` such that anything defined in `b`
	* and anything defined in `a` that is *not* defined in `b`
	* will be in the resulting pattern.
	*
	* The structure is maintained from `a`,
	* because the default pattern alignment is `in`,
	* see the section on `Pattern Alignment`
	* in the technical manual in the docs
	*
	* This is the inverse of `keep`
	*
	* See examples below
	* @name set
	* @param {Pattern} a
	* @param {Pattern} b
	* @returns {Pattern}
	* @memberof Pattern.prototype
	* @tags internals, combiners
	* @example
	* // because input pattern has `s` set,
	* // it overrides the "sine" declared earlier
	* note("c a f e").s("sine").set(s("triangle"))
	*/
	set: [(t, e) => e],
	/**
	* When called on a pattern `a`, with a input pattern `b` (`a.keep(b)`),
	* combines `a` and `b` such that anything defined in `a`,
	* and anything defined in `b` that is *not* defined in `a`
	* will be in the resulting pattern
	*
	* The structure is maintained from `a`,
	* because the default pattern alignment is `in`,
	* see the section on `Pattern Alignment`
	* in the technical manual in the docs
	*
	* This is the inverse of `set`
	*
	* See examples below
	* @name keep
	* @param {Pattern} a
	* @memberof Pattern.prototype
	* @returns {Pattern}
	* @tags internals, combiners
	* @example
	* // notes, already defined, will stay "c a f e",
	* // while "s", not defined, will be set to "piano"
	* note("c a f e").keep(note("e f a c").s("piano"))
	*/
	keep: [(t) => t],
	keepif: [(t, e) => e ? t : void 0],
	/**
	*
	* Assumes a pattern of numbers. Adds the given number to each item in the pattern.
	* @name add
	* @memberof Pattern.prototype
	* @tags math
	* @example
	* // Here, the triad 0, 2, 4 is shifted by different amounts
	* n("0 2 4".add("<0 3 4 0>")).scale("C:major")
	* // Without add, the equivalent would be:
	* // n("<[0 2 4] [3 5 7] [4 6 8] [0 2 4]>").scale("C:major")
	* @example
	* // You can also use add with notes:
	* note("c3 e3 g3".add("<0 5 7 0>"))
	* // Behind the scenes, the notes are converted to midi numbers:
	* // note("48 52 55".add("<0 5 7 0>"))
	*/
	add: [J$1((t, e) => t + e)],
	/**
	*
	* Like add, but the given numbers are subtracted.
	* @name sub
	* @memberof Pattern.prototype
	* @tags math
	* @example
	* n("0 2 4".sub("<0 1 2 3>")).scale("C4:minor")
	* // See add for more information.
	*/
	sub: [J$1((t, e) => t - e)],
	/**
	*
	* Multiplies each number by the given factor.
	* @name mul
	* @memberof Pattern.prototype
	* @tags math
	* @example
	* "<1 1.5 [1.66, <2 2.33>]>*4".mul(150).freq()
	*/
	mul: [J$1((t, e) => t * e)],
	/**
	*
	* Divides each number by the given factor.
	* @name div
	* @memberof Pattern.prototype
	* @tags math
	*/
	div: [J$1((t, e) => t / e)],
	/**
	*
	* Divides each number by the given factor and returns the remainder
	* @name mod
	* @memberof Pattern.prototype
	* @tags math
	*/
	mod: [J$1(N)],
	/**
	*
	* Raises each number to the power of the given factor
	* @name pow
	* @memberof Pattern.prototype
	* @tags math
	*/
	pow: [J$1(Math.pow)],
	/**
	*
	* Performs a bitwise `and` on each number and the given factor
	* @name band
	* @memberof Pattern.prototype
	* @tags math
	*/
	band: [J$1((t, e) => t & e)],
	/**
	*
	* Performs a bitwise `or` on each number and the given factor
	* @name bor
	* @memberof Pattern.prototype
	* @tags math
	*/
	bor: [J$1((t, e) => t | e)],
	/**
	*
	* Performs a bitwise `xor` on each number and the given factor
	* @name bxor
	* @memberof Pattern.prototype
	* @tags math
	*/
	bxor: [J$1((t, e) => t ^ e)],
	/**
	*
	* Performs a bitwise `left shift` on each number by the given factor
	* @name blshift
	* @memberof Pattern.prototype
	* @tags math
	*/
	blshift: [J$1((t, e) => t << e)],
	/**
	*
	* Performs a bitwise `right shift` on each number by the given factor
	* @name brshift
	* @memberof Pattern.prototype
	* @tags math
	*/
	brshift: [J$1((t, e) => t >> e)],
	/**
	* performs a < b
	* @name lt
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	lt: [(t, e) => t < e],
	/**
	* performs a > b
	* @name gt
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	gt: [(t, e) => t > e],
	/**
	* performs a <= b
	* @name lte
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	lte: [(t, e) => t <= e],
	/**
	* performs a >= b
	* @name gte
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	gte: [(t, e) => t >= e],
	/**
	* performs a == b
	* @name eq
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	eq: [(t, e) => t == e],
	/**
	* performs a === b (strictly equal)
	* @name eqt
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	eqt: [(t, e) => t === e],
	/**
	* performs a != b
	* @name ne
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	ne: [(t, e) => t != e],
	/**
	* performs a !== b (strictly not equal)
	* @name net
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	net: [(t, e) => t !== e],
	/**
	* performs a && b
	* @name and
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	and: [(t, e) => t && e],
	/**
	* performs a || b
	* @name or
	* @memberof Pattern.prototype
	* @tags math
	* @param {any} a
	* @param {any} b
	* @returns {Pattern} with boolean value(s)
	*/
	or: [(t, e) => t || e],
	func: [(t, e) => e(t)]
};
var zt = () => {
	for (const [t, [e, n]] of Object.entries(He$1)) f.prototype["_" + t] = function(r) {
		return this.fmap((s) => e(s, r));
	}, Object.defineProperty(f.prototype, t, {
		configurable: !0,
		get: function() {
			const r = this, s = (...o) => r[t][it](...o);
			for (const o of lt) s[o.toLowerCase()] = function(...i) {
				var u = r;
				i = P(i), n && (u = n(u), i = n(i));
				var c;
				return t === "keepif" ? (c = u["_op" + o](i, (l) => (d) => e(l, d)), c = c.removeUndefineds()) : c = u["_op" + o](i, (l) => (d) => We$1(l, d, e)), c;
			};
			return s.squeezein = s.squeeze, s;
		}
	});
};
var it = "in";
var lt = [
	"In",
	"Out",
	"Mix",
	"Squeeze",
	"SqueezeOut",
	"Reset",
	"Restart",
	"Poly"
];
var Fe$1 = lt.map((t) => t.toLowerCase());
(function() {
	zt();
	for (const t of lt) f.prototype[t.toLowerCase()] = function(...e) {
		return this.set[t.toLowerCase()](e);
	};
	f.prototype.struct = function(...t) {
		return this.keepif.out(...t);
	}, f.prototype.structAll = function(...t) {
		return this.keep.out(...t);
	}, f.prototype.mask = function(...t) {
		return this.keepif.in(...t);
	}, f.prototype.maskAll = function(...t) {
		return this.keep.in(...t);
	}, f.prototype.reset = function(...t) {
		return this.keepif.reset(...t);
	}, f.prototype.resetAll = function(...t) {
		return this.keep.reset(...t);
	}, f.prototype.restart = function(...t) {
		return this.keepif.restart(...t);
	}, f.prototype.restartAll = function(...t) {
		return this.keep.restart(...t);
	};
})();
var pr$1 = (t) => {
	t = t?.toLowerCase(), it !== t && Fe$1.includes(t) && (it = t, zt());
};
var hr$2 = A;
var dr$2 = A;
var mr$2 = mt$1;
var U = (t) => new f(() => [], t);
var q = U(1);
var M = U(0);
function S(t) {
	function e(r) {
		return r.span.spanCycles.map((s) => new w(h(s.begin).wholeCycle(), s, t));
	}
	const n = new f(e, 1);
	return n.__pure = t, n;
}
function ft$1(t) {
	return t instanceof f || t?._Pattern;
}
function p(t) {
	return ft$1(t) ? t : ot$1 && typeof t == "string" ? ot$1(t) : S(t);
}
function je$1(t) {
	let e = S([]);
	for (const n of t) e = e.bind((r) => n.fmap((s) => r.concat([s])));
	return e;
}
function A(...t) {
	t = t.map((r) => Array.isArray(r) ? P(...r) : p(r));
	const e = (r) => E(t.map((s) => {
		if (r.controls.propagateExceptions) return s.query(r);
		try {
			return s.query(r);
		} catch (o) {
			return Bt(o), [];
		}
	})), n = new f(e);
	return z$1 && (n._steps = F(...t.map((r) => r._steps))), n;
}
function pt(t, e) {
	if (e = e.map((o) => Array.isArray(o) ? P(...o) : p(o)), e.length === 0) return q;
	if (e.length === 1) return e[0];
	const [n, ...r] = e.map((o) => o._steps);
	return A(...t(z$1 ? n.maximum(...r) : void 0, e));
}
function Lt$1(...t) {
	return pt((e, n) => n.map((r) => r._steps.eq(e) ? r : B(r, U(e.sub(r._steps)))), t);
}
function Pt(...t) {
	return pt((e, n) => n.map((r) => r._steps.eq(e) ? r : B(U(e.sub(r._steps)), r)), t);
}
function Et(...t) {
	return pt((e, n) => n.map((r) => {
		if (r._steps.eq(e)) return r;
		const s = U(e.sub(r._steps).div(2));
		return B(s, r, s);
	}), t);
}
function Rt$1(...t) {
	return Et(...t);
}
function Ie$1(...t) {
	return Ve$1(p("repeat"), ...t);
}
function Ve$1(t, ...e) {
	const [n, ...r] = e.map((i) => i._steps), s = n.maximum(...r), o = {
		centre: Rt$1,
		left: Lt$1,
		right: Pt,
		expand: A,
		repeat: (...i) => mt$1(...i).steps(s)
	};
	return t.inhabit(o).fmap((i) => i(...e)).innerJoin().setSteps(s);
}
function j$1(...t) {
	if (t = t.map((r) => Array.isArray(r) ? O(...r) : p(r)), t.length) {
		if (t.length == 1) return t[0];
	} else return q;
	const e = function(r) {
		const s = r.span, o = N(s.begin.sam(), t.length), i = t[o], u = s.begin.floor().sub(s.begin.div(t.length).floor());
		return i.withHapTime((c) => c.add(u)).query(r.setSpan(s.withTime((c) => c.sub(u))));
	}, n = z$1 ? F(...t.map((r) => r._steps)) : void 0;
	return new f(e).splitQueries().setSteps(n);
}
function Wt$1(...t) {
	if (!t.length) return q;
	t = t.map(p);
	const e = function(n) {
		const r = N(Math.floor(n.span.begin), t.length);
		return t[r].query(n);
	};
	return new f(e).splitQueries();
}
function Y(...t) {
	return j$1(...t);
}
function yr$1(...t) {
	const e = t.reduce((n, [r]) => n + r, 0);
	return t = t.map(([n, r]) => [n, r.fast(n)]), B(...t).slow(e);
}
function wr$2(...t) {
	let e = h(0);
	for (let n of t) n.length == 2 && n.unshift(e), e = n[1];
	return A(...t.map(([n, r, s]) => S(p(s)).compress(h(n).div(e), h(r).div(e)))).slow(e).innerJoin();
}
function O(...t) {
	let e = j$1(...t);
	return t.length > 1 && (e = e._fast(t.length), e._steps = t.length), t.length == 1 && t[0].__steps_source && (t._steps = t[0]._steps), e;
}
function P(...t) {
	return O(...t);
}
function qt(...t) {
	return O(...t);
}
function ut$1(t) {
	return Array.isArray(t) ? t.length == 0 ? [q, 0] : t.length == 1 ? ut$1(t[0]) : [O(...t.map((e) => ut$1(e)[0])), t.length] : [p(t), 1];
}
var gr$1 = y((t, e) => p(e).mask(t));
var br$2 = y((t, e) => p(e).struct(t));
var _r$2 = y((t, e) => p(e).superimpose(...t));
var vr$1 = y((t, e) => p(e).withValue(t));
var qr$1 = y((t, e) => p(e).bind(t));
var kr$2 = y((t, e) => p(e).innerBind(t));
var Sr$2 = y((t, e) => p(e).outerBind(t));
var Ar$1 = y((t, e) => p(e).squeezeBind(t));
var Cr$1 = y((t, e) => p(e).stepBind(t));
var xr$2 = y((t, e) => p(e).polyBind(t));
var Br$1 = y((t, e) => p(e).set(t));
var Or$1 = y((t, e) => p(e).keep(t));
var Mr$1 = y((t, e) => p(e).keepif(t));
var Tr$1 = y((t, e) => p(e).add(t));
var Jr$1 = y((t, e) => p(e).sub(t));
var Nr$1 = y((t, e) => p(e).mul(t));
var zr$1 = y((t, e) => p(e).div(t));
var Lr$1 = y((t, e) => p(e).mod(t));
var Pr$1 = y((t, e) => p(e).pow(t));
var Er$1 = y((t, e) => p(e).band(t));
var Rr$1 = y((t, e) => p(e).bor(t));
var Wr$1 = y((t, e) => p(e).bxor(t));
var Hr$1 = y((t, e) => p(e).blshift(t));
var Fr$1 = y((t, e) => p(e).brshift(t));
var jr$2 = y((t, e) => p(e).lt(t));
var Ir$1 = y((t, e) => p(e).gt(t));
var Vr$1 = y((t, e) => p(e).lte(t));
var Dr$1 = y((t, e) => p(e).gte(t));
var Qr$1 = y((t, e) => p(e).eq(t));
var $r$1 = y((t, e) => p(e).eqt(t));
var Gr$1 = y((t, e) => p(e).ne(t));
var Ur$1 = y((t, e) => p(e).net(t));
var Kr$1 = y((t, e) => p(e).and(t));
var Xr$1 = y((t, e) => p(e).or(t));
var Yr$1 = y((t, e) => p(e).func(t));
function a(t, e, n = !0, r = !1, s = (o) => o.innerJoin()) {
	if (ft$1(t)) throw new Error(`Name argument for register is a pattern, try using single quotes ('name') instead of double quotes ("name")`);
	if (Array.isArray(t)) {
		const c = {};
		for (const l of t) c[l] = a(l, e, n, r, s);
		return c;
	}
	const o = e.length;
	var i;
	n ? i = function(...c) {
		c = c.map(p);
		const l = c[c.length - 1];
		let d;
		if (o === 1) d = e(l);
		else {
			const m = c.slice(0, -1);
			if (m.every((_) => _.__pure != null)) {
				const _ = m.map((v) => v.__pure), k = m.filter((v) => v.__pure_loc).map((v) => v.__pure_loc);
				d = e(..._, l), d = d.withContext((v) => {
					const x = (v.locations || []).concat(k);
					return {
						...v,
						locations: x
					};
				});
			} else {
				const [_, ...k] = m;
				let v = (...x) => e(...x, l);
				v = y(v, null, o - 1), d = s(k.reduce((x, nt) => x.appLeft(nt), _.fmap(v)));
			}
		}
		return r && (d._steps = l._steps), d;
	} : i = function(...c) {
		c = c.map(p);
		const l = e(...c);
		return r && (l._steps = c[c.length - 1]._steps), l;
	}, f.prototype[t] = function(...c) {
		if (o === 2 && c.length !== 1) c = [P(...c)];
		else if (o !== c.length + 1) throw new Error(`.${t}() expects ${o - 1} inputs but got ${c.length}.`);
		return c = c.map(p), i(...c, this);
	}, o > 1 && (f.prototype["_" + t] = function(...c) {
		const l = e(...c, this);
		return r && l.setSteps(this._steps), l;
	});
	const u = y(i, null, o);
	return Pe$1[t] = u, u;
}
function I(t, e, n = !0, r = !1, s = (o) => o.stepJoin()) {
	return a(t, e, n, r, s);
}
var Zr$1 = a("round", function(t) {
	return t.asNumber().fmap((e) => Math.round(e));
}), ts$1 = a("floor", function(t) {
	return t.asNumber().fmap((e) => Math.floor(e));
}), es$1 = a("log2", (t) => t.asNumber().fmap((e) => Math.log2(e))), ns$1 = a("ceil", function(t) {
	return t.asNumber().fmap((e) => Math.ceil(e));
}), rs$1 = a("toBipolar", function(t) {
	return t.fmap((e) => e * 2 - 1);
}), ss$1 = a("fromBipolar", function(t) {
	return t.fmap((e) => (e + 1) / 2);
}), os$1 = a("range", function(t, e, n) {
	return n.mul(e - t).add(t);
}), is$1 = a("rangex", function(t, e, n) {
	return n._range(Math.log(t), Math.log(e)).fmap(Math.exp);
}), us$1 = a("range2", function(t, e, n) {
	return n.fromBipolar()._range(t, e);
}), cs$1 = a("ratio", (t) => t.fmap((e) => Array.isArray(e) ? e.slice(1).reduce((n, r) => n / r, e[0]) : e)), as$1 = a("compress", function(t, e, n) {
	return t = h(t), e = h(e), t.gt(e) || t.gt(1) || e.gt(1) || t.lt(0) || e.lt(0) ? q : n._fastGap(h(1).div(e.sub(t)))._late(t);
}), { compressSpan: ls$1, compressspan: fs$1 } = a(["compressSpan", "compressspan"], function(t, e) {
	return e._compress(t.begin, t.end);
}), { fastGap: ps$1, fastgap: hs$1 } = a(["fastGap", "fastgap"], function(t, e) {
	const n = function(s) {
		const o = s.begin.sam(), i = s.begin.sub(o).mul(t).min(1), u = s.end.sub(o).mul(t).min(1);
		if (!(i >= 1)) return new g(o.add(i), o.add(u));
	}, r = function(s) {
		const o = s.part.begin, i = s.part.end, u = o.sam(), c = o.sub(u).div(t).min(1), l = i.sub(u).div(t).min(1), d = new g(u.add(c), u.add(l));
		return new w(s.whole ? new g(d.begin.sub(o.sub(s.whole.begin).div(t)), d.end.add(s.whole.end.sub(i).div(t))) : void 0, d, s.value, s.context);
	};
	return e.withQuerySpanMaybe(n).withHap(r).splitQueries();
}), ds$1 = a("focus", function(t, e, n) {
	return t = h(t), e = h(e), n._early(t.sam())._fast(h(1).div(e.sub(t)))._late(t);
}), { focusSpan: ms$1, focusspan: ys$1 } = a(["focusSpan", "focusspan"], function(t, e) {
	return e._focus(t.begin, t.end);
}), ws$1 = a("ply", function(t, e) {
	const n = e.fmap((r) => S(r)._fast(t)).squeezeJoin();
	return z$1 && (n._steps = h(t).mulmaybe(e._steps)), n;
}), gs$1 = a("fast", function(t, e) {
	return t === 0 ? q : (t = h(t), e.withQueryTime((r) => r.mul(t)).withHapTime((r) => r.div(t)).setSteps(e._steps));
}, !0, !0), { slow: bs$1, sparsity: _s$1 } = a(["slow", "sparsity"], function(t, e) {
	return t === 0 ? q : e._fast(h(1).div(t));
}), vs$1 = a("inside", function(t, e, n) {
	return e(n._slow(t))._fast(t);
}), qs$1 = a("outside", function(t, e, n) {
	return e(n._fast(t))._slow(t);
}), ks$1 = a("lastOf", function(t, e, n) {
	const r = Array(t - 1).fill(n);
	return r.push(e(n)), Wt$1(...r);
}), { firstOf: Ss$1, every: As$1 } = a(["firstOf", "every"], function(t, e, n) {
	const r = Array(t - 1).fill(n);
	return r.unshift(e(n)), Wt$1(...r);
}), Cs$1 = a("apply", function(t, e) {
	return t(e);
}), xs$1 = a("cpm", function(t, e) {
	return e._fast(t / 60 / 1);
}), Bs$1 = a("early", function(t, e) {
	return t = h(t), e.withQueryTime((n) => n.add(t)).withHapTime((n) => n.sub(t));
}, !0, !0), De$1 = a("late", function(t, e) {
	return t = h(t), e._early(h(0).sub(t));
}, !0, !0), Os$1 = a("zoom", function(t, e, n) {
	if (e = h(e), t = h(t), t.gte(e)) return M;
	const r = e.sub(t), s = z$1 ? n._steps?.mulmaybe(r) : void 0;
	return n.withQuerySpan((o) => o.withCycle((i) => i.mul(r).add(t))).withHapSpan((o) => o.withCycle((i) => i.sub(t).div(r))).splitQueries().setSteps(s);
}), { zoomArc: Ms$1, zoomarc: Ts$1 } = a(["zoomArc", "zoomarc"], function(t, e) {
	return e.zoom(t.begin, t.end);
}), Js$1 = a("bite", (t, e, n) => e.fmap((r) => (s) => {
	const o = h(r).div(s).mod(1), i = o.add(h(1).div(s));
	return n.zoom(o, i);
}).appLeft(t).squeezeJoin(), !1), { isobite: Ns$1, cyclestruct: zs$1, cycleStruct: Ls$1 } = a([
	"isobite",
	"cyclestruct",
	"cycleStruct"
], (t, e) => {
	const n = new f((s) => {
		const o = t.withQuerySpan((u) => u.begin.wholeCycle()).query(s).filter((u) => u.value != 0).sort((u, c) => u.whole.begin - c.whole.begin).map((u, c) => u.withValue((l) => c)), i = [];
		for (const u of o) {
			const c = s.span.intersection(u.part);
			c && i.push(new w(u.whole, c, u.value, u.context));
		}
		return i;
	}).splitQueries(), r = new f((s) => {
		const o = t.withQuerySpan((i) => i.begin.wholeCycle()).query(s).filter((i) => i.value != 0).length;
		return [new w(s.span.begin.wholeCycle(), s.span, o, {})];
	}).splitQueries();
	return e.fast(r).bite(r, n);
}, !1), Ps$1 = a("linger", function(t, e) {
	return t == 0 ? q : t < 0 ? e._zoom(t.add(1), 1)._slow(t) : e._zoom(0, t)._slow(t);
}, !0, !0), { segment: Es$1, seg: Rs$1 } = a(["segment", "seg"], function(t, e) {
	return e.struct(S(!0)._fast(t)).setSteps(t);
}), Ws$1 = a("swingBy", (t, e, n) => n.inside(e, De$1(A(qt(0, q), qt(q, t / 2).late(t / 2))))), Hs$1 = a("swing", (t, e) => e.swingBy(1 / 3, t)), { invert: Fs$1, inv: js$1 } = a(["invert", "inv"], function(t) {
	return t.fmap((e) => !e);
}, !0, !0), Is$1 = a("when", function(t, e, n) {
	return t ? e(n) : n;
}), Vs$1 = a("off", function(t, e, n) {
	return A(n, e(n.late(t)));
}), Ds$1 = a("brak", function(t) {
	return t.when(j$1(!1, !0), (e) => O(e, q)._late(.25));
}), Qe$1 = a("rev", function(t) {
	const e = function(n) {
		const r = n.span, s = r.begin.sam(), o = r.begin.nextSam(), i = function(c) {
			const l = c.withTime((m) => s.add(o.sub(m))), d = l.begin;
			return l.begin = l.end, l.end = d, l;
		};
		return t.query(n.setSpan(i(r))).map((c) => c.withSpan(i));
	};
	return new f(e).splitQueries();
}, !1, !0), Qs$1 = a("revv", function(t) {
	const e = (n) => new g(h(0).sub(n.end), h(0).sub(n.begin));
	return t.withQuerySpan(e).withHapSpan(e);
}), $s$1 = a("pressBy", function(t, e) {
	return e.fmap((n) => S(n).compress(t, 1)).squeezeJoin();
}), Gs$1 = a("press", function(t) {
	return t._pressBy(.5);
});
f.prototype.hush = function() {
	return q;
};
var Us$1 = a("palindrome", function(t) {
	return t.lastOf(2, Qe$1);
}, !0, !0), { echoWith: Ks$1, echowith: Xs$1, stutWith: Ys$1, stutwith: Zs$1 } = a([
	"echoWith",
	"echowith",
	"stutWith",
	"stutwith"
], function(t, e, n, r) {
	return A(...Z$1(0, t - 1).map((s) => n(r.late(h(e).mul(s)), s)));
}), $e$1 = a("applyN", function(t, e, n) {
	let r = n;
	for (let s = 0; s < t; s++) r = e(r);
	return r;
}), to$1 = a(["plyWith", "plywith"], function(t, e, n) {
	const r = n.fmap((s) => Y(...Z$1(0, t - 1).map((o) => $e$1(o, e, s)))._fast(t)).squeezeJoin();
	return z$1 && (r._steps = h(t).mulmaybe(n._steps)), r;
}), eo$1 = a(["plyForEach", "plyforeach"], function(t, e, n) {
	const r = n.fmap((s) => Y(Y(S(s), ...Z$1(1, t - 1).map((o) => e(S(s), o))))._fast(t)).squeezeJoin();
	return z$1 && (r._steps = h(t).mulmaybe(n._steps)), r;
}), ht$1 = function(t, e, n = !1) {
	return t = h(t), j$1(...Z$1(0, t.sub(1)).map((r) => n ? e.late(h(r).div(t)) : e.early(h(r).div(t))));
}, no$1 = a("iter", function(t, e) {
	return ht$1(t, e, !1);
}, !0, !0), { iterBack: ro$1, iterback: so$1 } = a(["iterBack", "iterback"], function(t, e) {
	return ht$1(t, e, !0);
}, !0, !0), { repeatCycles: oo$1 } = a("repeatCycles", function(t, e) {
	return new f(function(n) {
		const r = n.span.begin.sam(), s = r.div(t).sam(), o = r.sub(s);
		return n = n.withSpan((i) => i.withTime((u) => u.sub(o))), e.query(n).map((i) => i.withSpan((u) => u.withTime((c) => c.add(o))));
	}).splitQueries();
}, !0, !0), dt$1 = function(t, e, n, r = !1, s = !1) {
	const o = Array(t - 1).fill(!1);
	o.unshift(!0);
	const i = ht$1(t, P(...o), !r);
	return s || (n = n.repeatCycles(t)), n.when(i, e);
}, { chunk: io$1, slowchunk: uo$1, slowChunk: co$1 } = a([
	"chunk",
	"slowchunk",
	"slowChunk"
], function(t, e, n) {
	return dt$1(t, e, n, !1, !1);
}, !0, !0), { chunkBack: ao$1, chunkback: lo$1 } = a(["chunkBack", "chunkback"], function(t, e, n) {
	return dt$1(t, e, n, !0);
}, !0, !0), { fastchunk: fo$1, fastChunk: po$1 } = a(["fastchunk", "fastChunk"], function(t, e, n) {
	return dt$1(t, e, n, !1, !0);
}, !0, !0), { chunkinto: ho$1, chunkInto: mo$1 } = a(["chunkinto", "chunkInto"], function(t, e, n) {
	return n.into(O(!0, ...Array(t - 1).fill(!1))._iterback(t), e);
}), { chunkbackinto: yo$1, chunkBackInto: wo$1 } = a(["chunkbackinto", "chunkBackInto"], function(t, e, n) {
	return n.into(O(!0, ...Array(t - 1).fill(!1))._iter(t)._early(1), e);
}), go$1 = a("bypass", function(t, e) {
	return t = !!parseInt(t), t ? q : e;
}, !0, !0), { ribbon: bo$1, rib: _o$1 } = a(["ribbon", "rib"], (t, e, n) => n.early(t).restart(S(1).slow(e)));
f.prototype.tag = function(t) {
	return this.withContext((e) => ({
		...e,
		tags: (e.tags || []).concat([t])
	}));
};
var vo$1 = a("filter", (t, e) => e.withHaps((n) => n.filter(t)));
var qo$1 = a("filterWhen", (t, e) => e.filter((n) => t(n.whole.begin)));
var ko$1 = a("within", (t, e, n, r) => A(n(r.filterWhen((s) => s.cyclePos() >= t && s.cyclePos() <= e)), r.filterWhen((s) => s.cyclePos() < t || s.cyclePos() > e)));
f.prototype.stepJoin = function() {
	const t = this, e = B(...kt(St(t.queryArc(0, 1))))._steps, n = function(r) {
		return B(...kt(St(t.early(r.span.begin.sam()).query(r.setSpan(new g(h(0), h(1))))))).query(r);
	};
	return new f(n, e);
};
f.prototype.stepBind = function(t) {
	return this.fmap(t).stepJoin();
};
function kt(t) {
	const e = t.filter((o, i) => i.hasSteps).reduce((o, i) => o.add(i), h(0)), n = G(t.map((o, i) => i._steps)).reduce((o, i) => o.add(i), h(0)), r = e.eq(0) ? void 0 : n.div(e);
	function s(o, i) {
		return i._steps === void 0 ? [o.mulmaybe(r), i] : [i._steps, i];
	}
	return t.map((o) => s(...o));
}
function St(t) {
	const e = E(t.map((s) => [s.part.begin, s.part.end]));
	return we$1(Ae$1([
		h(0),
		h(1),
		...e
	])).map((s) => [s[1].sub(s[0]), A(...Ge$1(new g(...s), t).map((o) => o.value.withHap((i) => i.setContext(i.combineContext(o)))))]);
}
function Ge$1(t, e) {
	return G(e.map((n) => Ue$1(t, n)));
}
function Ue$1(t, e) {
	const n = t.intersection(e.part);
	if (n != null) return new w(e.whole, n, e.value, e.context);
}
var Ke$1 = a("pace", function(t, e) {
	return e._steps === void 0 ? e : e._steps.eq(h(0)) ? M : e._fast(h(t).div(e._steps)).setSteps(t);
});
function Xe$1(t, ...e) {
	const n = e.map((s) => ut$1(s));
	if (n.length == 0) return q;
	t == 0 && (t = n[0][1]);
	const r = [];
	for (const s of n) s[1] != 0 && (t == s[1] ? r.push(s[0]) : r.push(s[0]._fast(h(t).div(h(s[1])))));
	return A(...r);
}
function mt$1(...t) {
	if (Array.isArray(t[0])) return Xe$1(0, ...t);
	if (t = t.filter((r) => r.hasSteps), t.length == 0) return q;
	const e = F(...t.map((r) => r._steps));
	if (e.eq(h(0))) return M;
	const n = A(...t.map((r) => r.pace(e)));
	return n._steps = e, n;
}
function B(...t) {
	if (t.length === 0) return M;
	const e = (i) => Array.isArray(i) ? i : [i._steps ?? 1, i];
	if (t = t.map(e), t.find((i) => i[0] === void 0)) {
		const i = t.map((c) => c[0]).filter((c) => c !== void 0);
		if (i.length === 0) return O(...t.map((c) => c[1]));
		if (i.length === t.length) return M;
		const u = i.reduce((c, l) => c.add(l), h(0)).div(i.length);
		for (let c of t) c[0] === void 0 && (c[0] = u);
	}
	if (t.length == 1) return p(t[0][1]).withSteps((u) => t[0][0]);
	const n = t.map((i) => i[0]).reduce((i, u) => i.add(u), h(0));
	let r = h(0);
	const s = [];
	for (const [i, u] of t) {
		if (h(i).eq(0)) continue;
		const c = r.add(i);
		s.push(p(u)._compress(r.div(n), c.div(n))), r = c;
	}
	const o = A(...s);
	return o._steps = n, o;
}
function Ye$1(...t) {
	t = t.map((s) => Array.isArray(s) ? s.map(p) : [p(s)]);
	const e = F(...t.map((s) => h(s.length)));
	let n = [];
	for (let s = 0; s < e; ++s) n.push(...t.map((o) => o.length == 0 ? q : o[s % o.length]));
	n = n.filter((s) => s.hasSteps && s._steps > 0);
	const r = n.reduce((s, o) => s.add(o._steps), h(0));
	return n = B(...n), n._steps = r, n;
}
var Ze$1 = I("take", function(t, e) {
	if (!e.hasSteps || e._steps.lte(0) || (t = h(t), t.eq(0))) return M;
	const n = t < 0;
	n && (t = t.abs());
	const r = t.div(e._steps);
	return r.lte(0) ? M : r.gte(1) ? e : n ? e.zoom(h(1).sub(r), 1) : e.zoom(0, r);
});
var tn$1 = I("drop", function(t, e) {
	return e.hasSteps ? (t = h(t), t.lt(0) ? e.take(e._steps.add(t)) : e.take(h(0).sub(e._steps.sub(t)))) : M;
});
var en$1 = I("extend", function(t, e) {
	return e.fast(t).expand(t);
});
var So$1 = I("replicate", function(t, e) {
	return e.repeatCycles(t).fast(t).expand(t);
});
var nn$1 = I("expand", function(t, e) {
	return e.withSteps((n) => n.mul(h(t)));
});
var rn$1 = I("contract", function(t, e) {
	return e.withSteps((n) => n.div(h(t)));
});
f.prototype.shrinklist = function(t) {
	const e = this;
	if (!e.hasSteps) return [e];
	let [n, r] = Array.isArray(t) ? t : [t, e._steps];
	if (n = h(n), r === 0 || n === 0) return [e];
	const s = n > 0, o = [];
	if (s) {
		const i = h(1).div(e._steps).mul(n);
		for (let u = 0; u < r; ++u) {
			const c = i.mul(u);
			if (c.gt(1)) break;
			o.push([c, 1]);
		}
	} else {
		n = h(0).sub(n);
		const i = h(1).div(e._steps).mul(n);
		for (let u = 0; u < r; ++u) {
			const c = h(1).sub(i.mul(u));
			if (c.lt(0)) break;
			o.push([h(0), c]);
		}
	}
	return o.map((i) => e.zoom(...i));
};
var sn$1 = (t, e) => e.shrinklist(t);
f.prototype.growlist = function(t) {
	return this.shrinklist(t).reverse();
};
var Ao$1 = (t, e) => e.growlist(t);
var on$1 = a("shrink", function(t, e) {
	if (!e.hasSteps) return M;
	const n = e.shrinklist(t), r = B(...n);
	return r._steps = n.reduce((s, o) => s.add(o._steps), h(0)), r;
}, !0, !1, (t) => t.stepJoin());
var Co$1 = a("grow", function(t, e) {
	if (!e.hasSteps) return M;
	const n = e.shrinklist(h(0).sub(t));
	n.reverse();
	const r = B(...n);
	return r._steps = n.reduce((s, o) => s.add(o._steps), h(0)), r;
}, !0, !1, (t) => t.stepJoin());
var un$1 = function(t, ...e) {
	return t.tour(...e);
};
f.prototype.tour = function(...t) {
	return B(...[].concat(...t.map((e, n) => [
		...t.slice(0, t.length - n),
		this,
		...t.slice(t.length - n)
	]), this, ...t));
};
var cn$1 = function(...t) {
	t = t.filter((r) => r.hasSteps);
	const e = j$1(...t.map((r) => r._slow(r._steps))), n = F(...t.map((r) => r._steps));
	return e._fast(n).setSteps(n);
};
var xo$1 = B;
var an$1 = B;
var Bo$1 = B;
var Oo$1 = Ye$1;
var Mo$1 = mt$1;
f.prototype.s_polymeter = f.prototype.polymeter;
var To$1 = on$1;
f.prototype.s_taper = f.prototype.shrink;
var Jo$1 = sn$1;
f.prototype.s_taperlist = f.prototype.shrinklist;
var No$1 = Ze$1;
f.prototype.s_add = f.prototype.take;
var zo$1 = tn$1;
f.prototype.s_sub = f.prototype.drop;
var Lo$1 = nn$1;
f.prototype.s_expand = f.prototype.expand;
var Po$1 = en$1;
f.prototype.s_extend = f.prototype.extend;
var Eo$1 = rn$1;
f.prototype.s_contract = f.prototype.contract;
var Ro$1 = un$1;
f.prototype.s_tour = f.prototype.tour;
var Wo$1 = cn$1;
f.prototype.s_zip = f.prototype.zip;
var Ho$1 = Ke$1;
f.prototype.steps = f.prototype.pace;
var Fo$1 = (t) => S(1).withValue(() => p(t())).innerJoin(), ln$1 = (t) => (e, n, r) => {
	e = h(e).mod(n), n = h(n);
	const s = e.div(n), o = e.add(1).div(n);
	return t(r.fmap((i) => S(i)._compress(s, o)));
}, { beat: jo$1 } = a(["beat"], ln$1((t) => t.innerJoin())), Ht$1 = (t, e, n) => {
	n = h(n);
	const r = h(1).div(t.length), s = (u) => {
		const c = [];
		for (const [l, d] of u.entries()) d && c.push([h(l).div(u.length), d]);
		return c;
	}, o = at$1(([u, c], [l, d]) => {
		const m = n.mul(l - u).add(u);
		return new g(m, m.add(r));
	}, s(t), s(e));
	function i(u) {
		const c = u.span.begin.sam(), l = u.span.cycleArc(), d = [];
		for (const m of o) {
			const _ = m.intersection(l);
			_ !== void 0 && d.push(new w(m.withTime((k) => k.add(c)), _.withTime((k) => k.add(c)), !0));
		}
		return d;
	}
	return new f(i).splitQueries();
}, Io$1 = (t, e, n) => (t = p(t), e = p(e), n = p(n), t.innerBind((r) => e.innerBind((s) => n.innerBind((o) => Ht$1(r, s, o))))), Ft$1 = (t) => {
	let n = S(y((...r) => r, null, t.length));
	for (const r of t) n = n.appBoth(p(r));
	return n;
}, tt = (t) => Array.isArray(t) ? Ft$1(t) : p(t);
f.prototype.partials = function(t) {
	return this.withValue((e) => (n) => ({
		...e,
		partials: n
	})).appLeft(tt(t));
};
var Vo$1 = (t) => tt(t).as("partials");
f.prototype.phases = function(t) {
	return this.withValue((e) => (n) => ({
		...e,
		phases: n
	})).appLeft(tt(t));
};
var Do$1 = (t) => tt(t).as("phases");
f.prototype.FX = function(...t) {
	return t = t.map(p), this.withValue((e) => (n) => {
		const r = e.FX ?? [];
		return {
			...e,
			FX: r.concat(n)
		};
	}).appLeft(Ft$1(t));
};
var fn$1 = (t) => {
	let n = S(y((...r) => r, null, t.length));
	for (const r of t) n = n.appLeft(r);
	return n;
};
f.prototype.worklet = function(t, ...e) {
	return e = e.map(p), this.outerBind((n) => fn$1(e).withValue((r) => {
		const s = n.workletInputs ?? [];
		return {
			...n,
			workletSrc: t,
			workletInputs: s.concat(r)
		};
	}));
};
var Qo$1 = (...t) => S({}).worklet(...t), $o$1 = (t, e = 10, n = 0) => (Array.isArray(t) && (t = P(t)), t = p(t), e = p(e), n = p(n), n.withValue((r) => e.withValue((s) => t.withValue((o) => {
	let i = [], u = o;
	for (; u > 0;) i.unshift(u % s), u = Math.floor(u / s);
	return r && i.length > r && (i = i.slice(-1 * r)), P(i);
}).squeezeJoin()).squeezeJoin()).squeezeJoin()), pn$1 = function(t, e) {
	const [n, r] = t, [s, o] = e, [i, u] = Jt$1(r, s);
	return [[r, n - r], [at$1((c, l) => c.concat(l), i, o), u]];
}, hn$1 = function(t, e) {
	const [n, r] = t, [s, o] = e, [i, u] = Jt$1(n, o);
	return [[n, r - n], [at$1((l, d) => l.concat(d), s, i), u]];
}, jt = function(t, e) {
	const [n, r] = t;
	return Math.min(n, r) <= 1 ? [t, e] : jt(...n > r ? pn$1(t, e) : hn$1(t, e));
}, It$1 = function(t, e) {
	const n = t < 0, r = Math.abs(t), s = e - r, o = Array(r).fill([1]), i = Array(s).fill([0]), u = jt([r, s], [o, i]), c = E(u[1][0]).concat(E(u[1][1]));
	return n ? c.map((l) => 1 - l) : c;
}, Vt$1 = function(t, e, n) {
	const r = It$1(t, e);
	return n ? Ot(r, -n) : r;
}, dn$1 = function(t, e, n, r) {
	var s = Vt$1(t, e, 0);
	const o = s.indexOf(1);
	s = Ot(s, o), e = Math.abs(e);
	const i = s.join("").split("1").slice(1).map((u) => [u.length + 1, !0]);
	return r.struct(an$1(...i).late(h(n + o).div(e)));
}, K$1 = function(t, e, n, r) {
	if (e === 0 || t === 0) return q;
	const s = Math.ceil(Math.abs(t) / Math.abs(e)), o = s * e;
	return o < 0 ? dn$1(t, -o, n, r.fast(s)).slow(s) : r.fast(s).struct(Vt$1(t, o, n)).slow(s);
}, Go$1 = a("euclid", function(t, e, n) {
	return K$1(t, e, 0, n);
}), Uo$1 = a("bjork", function(t, e) {
	Array.isArray(t) || (t = [t]);
	const [n, r = n, s = 0] = t;
	return K$1(n, r, s, e);
}), { euclidrot: Ko$1, euclidRot: Xo$1 } = a(["euclidrot", "euclidRot"], function(t, e, n, r) {
	return K$1(t, e, n, r);
}), Yo$1 = a(["euclidLegato"], function(t, e, n) {
	return K$1(t, -e, 0, n);
}), Zo$1 = a(["euclidLegatoRot"], function(t, e, n, r) {
	return K$1(t, -e, n, r);
}), { euclidish: ti$1, eish: ei$1 } = a(["euclidish", "eish"], function(t, e, n, r) {
	const s = Ht$1(It$1(t, e), new Array(t).fill(1), n);
	return r.struct(s).setSteps(e);
});
var Q$1 = {};
var ni$1 = function() {
	mn$1();
}, mn$1 = function() {
	Q$1 = {};
}, ri$1 = a("timeline", function(t, e) {
	t = p(t);
	const n = function(r) {
		const s = !!r.controls.cyclist, o = t.query(r), i = [];
		for (const u of o) {
			const c = u.value;
			let l;
			if (c === 0) l = 0;
			else if (c in Q$1) l = Q$1[c];
			else {
				const m = u.wholeOrPart();
				!s || r.span.begin.lt(m.midpoint()) ? l = m.begin : l = m.end;
			}
			s && (Q$1[c] = l, c !== 0 && delete Q$1[-c]);
			const d = e.late(l).query(r.setSpan(u.part)).map((m) => m.setContext(m.combineContext(u)));
			i.push(...d);
		}
		return i;
	};
	return new f(n, e._steps);
}, !1), L$1 = function(t, e, n = !0) {
	const r = Array.isArray(t), s = Object.keys(t).length;
	return t = Be$1(t, p), s === 0 ? q : e.fmap((o) => {
		let i = o;
		return r && (i = n ? Math.round(i) % s : ge$1(Math.round(i), 0, t.length - 1)), t[i];
	});
}, yn$1 = function(t, e) {
	return Array.isArray(e) && ([e, t] = [t, e]), wn$1(t, e);
}, wn$1 = a("pick", function(t, e) {
	return L$1(t, e, !1).innerJoin();
}), gn$1 = a("pickmod", function(t, e) {
	return L$1(t, e, !0).innerJoin();
}), si$1 = a("pickF", function(t, e, n) {
	return n.apply(yn$1(e, t));
}), oi$1 = a("pickmodF", function(t, e, n) {
	return n.apply(gn$1(e, t));
}), ii$1 = a("pickOut", function(t, e) {
	return L$1(t, e, !1).outerJoin();
}), ui$1 = a("pickmodOut", function(t, e) {
	return L$1(t, e, !0).outerJoin();
}), ci$1 = a("pickRestart", function(t, e) {
	return L$1(t, e, !1).restartJoin();
}), ai$1 = a("pickmodRestart", function(t, e) {
	return L$1(t, e, !0).restartJoin();
}), li$1 = a("pickReset", function(t, e) {
	return L$1(t, e, !1).resetJoin();
}), fi$1 = a("pickmodReset", function(t, e) {
	return L$1(t, e, !0).resetJoin();
}), { inhabit: pi$1, pickSqueeze: hi$1 } = a(["inhabit", "pickSqueeze"], function(t, e) {
	return L$1(t, e, !1).squeezeJoin();
}), { inhabitmod: di$1, pickmodSqueeze: mi$1 } = a(["inhabitmod", "pickmodSqueeze"], function(t, e) {
	return L$1(t, e, !0).squeezeJoin();
}), yi$1 = (t, e) => (e = e.map(p), e.length == 0 ? q : t.fmap((n) => {
	const r = N(Math.round(n), e.length);
	return e[r];
}).squeezeJoin());
function wi$1(t) {
	return new f((e) => [new w(void 0, e.span, t)]);
}
var C = (t) => {
	const e = (n) => [new w(void 0, n.span, t(n.span.begin, n.controls))];
	return new f(e);
};
var et = C((t) => N(t, 1));
var Dt$1 = et.toBipolar();
var yt$1 = C((t) => 1 - N(t, 1));
var Qt$1 = yt$1.toBipolar();
var $t = C((t) => Math.sin(Math.PI * 2 * t));
var bn$1 = $t.fromBipolar();
var gi$1 = bn$1._early(h(1).div(4));
var bi$1 = $t._early(h(1).div(4));
var _n$1 = C((t) => Math.floor(N(t * 2, 2)));
var _i$1 = _n$1.toBipolar();
var vn$1 = C((t) => 1 - Math.floor(N(t * 2, 2)));
var vi$1 = vn$1.toBipolar();
var qi$1 = O(et, yt$1);
var ki$1 = O(Dt$1, Qt$1);
var Si$1 = O(yt$1, et);
var Ai$1 = O(Qt$1, Dt$1);
var Ci$1 = C(D);
var wt$1 = 0;
var gt$1 = 0;
typeof window < "u" && document.addEventListener("mousemove", (t) => {
	wt$1 = t.clientY / document.body.clientHeight, gt$1 = t.clientX / document.body.clientWidth;
});
var xi$1 = C(() => wt$1);
var Bi$1 = C(() => wt$1);
var Oi$1 = C(() => gt$1);
var Mi$1 = C(() => gt$1);
var qn$1 = (t) => (t |= 0, t ^= t >>> 16, t = Math.imul(t, 0x85ebca6b), t ^= t >>> 13, t = Math.imul(t, 0xc2b2ae35), t ^= t >>> 16, t >>> 0);
var kn$1 = (t) => Math.floor(t * 536870912);
var Sn$1 = (t, e = 0, n = 0) => {
	const r = t >>> 0 >>> 0, s = Math.floor(t / 4294967296) >>> 0;
	let o = r ^ Math.imul(s ^ 0x85ebca6b, 0xc2b2ae35);
	return o ^= Math.imul(e ^ 0x7f4a7c15, 0x9e3779b9), o ^= Math.imul(n ^ 374761393, 668265261), o >>> 0;
};
var At = (t, e = 0, n = 0) => qn$1(Sn$1(t, e, n)) / 4294967296;
var An$1 = (t, e, n = 0) => {
	const r = kn$1(t);
	if (e === 1) return At(r, 0, n);
	const s = new Array(e);
	for (let o = 0; o < e; o++) s[o] = At(r, o, n);
	return s;
};
var Gt$1 = (t) => {
	const e = t << 13 ^ t, n = e >> 17 ^ e;
	return n << 5 ^ n;
};
var Cn$1 = (t) => t - Math.trunc(t);
var xn$1 = (t) => Gt$1(Math.trunc(Cn$1(t / 300) * 536870912));
var Ct = (t) => t % 536870912 / 536870912;
var Bn$1 = (t, e) => {
	if (e === 1) return Math.abs(Ct(t));
	const n = [];
	for (let r = 0; r < e; r++) n.push(Ct(t)), t = Gt$1(t);
	return n;
};
var On$1 = (t, e) => Bn$1(xn$1(t), e);
var Ut$1 = "legacy";
var R = (t, e = 1, n = 0) => Ut$1 === "legacy" ? On$1(t + n, e) : An$1(t, e, n);
var Ti$1 = (t = "legacy") => Ut$1 = t;
var Mn$1 = (t) => et.range(0, t).round().segment(t);
var Ji$1 = (t) => {
	return Tn$1(t, p(t).log2().floor().add(1));
};
var Tn$1 = (t, e = 16) => {
	e = p(e);
	const n = Mn$1(e).mul(-1).add(e.sub(1));
	return p(t).segment(e).brshift(n).band(S(1));
};
var Ni$1 = (t) => {
	return Jn$1(t, p(t).log2().floor().add(1));
};
var Jn$1 = (t, e = 16) => p(t).withValue((n) => (r) => {
	const s = [];
	for (let o = r - 1; o >= 0; o--) s.push(n >> o & 1);
	return s;
}).appLeft(p(e));
var zi$1 = (t) => C((e, n) => (r) => R(e, r, n.randSeed).map(Math.abs)).appLeft(p(t));
var Nn$1 = (t) => C((e, n) => {
	let r = R(e.floor().add(.5), t, n.randSeed);
	Array.isArray(r) || (r = [r]);
	return r.map((i, u) => [i, u]).sort((i, u) => (i[0] > u[0]) - (i[0] < u[0])).map((i) => i[1])[N(e.cyclePos().mul(t).floor(), t)];
})._segment(t);
var Kt$1 = (t, e, n) => {
	const r = [...Array(e).keys()].map((s) => n.zoom(h(s).div(e), h(s + 1).div(e)));
	return t.fmap((s) => r[s].repeatCycles(e)._fast(e)).innerJoin();
};
var Li$1 = a("shuffle", (t, e) => Kt$1(Nn$1(t), t, e));
var Pi$1 = a("scramble", (t, e) => Kt$1(Yt$1(t)._segment(t), t, e));
var zn$1 = (t, e) => new f((n) => {
	let { randSeed: r, ...s } = n.controls;
	return r = t(r), e.query(n.setControls({
		...s,
		randSeed: r
	}));
}, e._steps);
var Ei$1 = a("seed", (t, e) => zn$1(() => t, e));
var T$1 = C((t, e) => R(t, 1, e.randSeed));
var Ri$1 = T$1.toBipolar();
var Xt$1 = (t) => T$1.fmap((e) => e < t);
var Wi$1 = (t) => p(t).fmap(Xt$1).innerJoin();
var Hi$1 = Xt$1(.5);
var Yt$1 = (t) => T$1.fmap((e) => Math.trunc(e * t));
var Fi$1 = (t) => p(t).fmap(Yt$1).innerJoin();
var Zt$1 = (t, e) => (e = e.map(p), e.length == 0 ? q : t.range(0, e.length).fmap((n) => {
	const r = Math.min(Math.max(Math.floor(n), 0), e.length - 1);
	return e[r];
}));
var bt$1 = (t, e) => Zt$1(t, e).outerJoin();
var te$1 = (t, e) => Zt$1(t, e).innerJoin();
var ji$1 = (...t) => bt$1(T$1, t);
var Ii$1 = (...t) => te$1(T$1, t);
f.prototype.choose = function(...t) {
	return bt$1(this, t);
};
f.prototype.choose2 = function(...t) {
	return bt$1(this.fromBipolar(), t);
};
var Ln$1 = (...t) => te$1(T$1.segment(1), t);
var Vi$1 = Ln$1;
var ee$1 = function(t, ...e) {
	const n = e.map((u) => p(u[0])), r = [];
	let s = S(0);
	for (const u of e) s = s.add(u[1]), r.push(s);
	const o = je$1(r), i = function(u) {
		const c = s.mul(u);
		return o.fmap((l) => (d) => n[l.findIndex((m) => m > d, l)]).appLeft(c);
	};
	return t.bind(i);
};
var Pn$1 = (...t) => ee$1(...t).outerJoin();
var Di$1 = (...t) => Pn$1(T$1, ...t);
var En$1 = (...t) => ee$1(T$1.segment(1), ...t).innerJoin();
var Qi$1 = En$1;
function Rn$1(t, e = 0) {
	let n = Math.floor(t), r = n + 1;
	const s = (l) => 6 * l ** 5 - 15 * l ** 4 + 10 * l ** 3, o = (l) => (d) => (m) => d + s(l) * (m - d), i = R(n, 1, e), u = R(r, 1, e);
	return o(t - n)(i)(u);
}
function Wn$1(t, e = 0) {
	const n = Math.floor(t), r = n + 1, s = R(n, 1, e);
	return ((l, d, m) => l + m * (d - l))(s, s + R(r, 1, e), (t - n) / (r - n)) / 2;
}
var $i$1 = C((t, e) => Rn$1(t, e.randSeed));
var Gi$1 = C((t, e) => Wn$1(t, e.randSeed));
var Ui$1 = a("degradeByWith", (t, e, n) => (ft$1(t) || (t = S(t)), n.fmap((r) => (s) => r).appLeft(t.filterValues((r) => r > e))));
var Ki$1 = a("degradeBy", function(t, e) {
	return e._degradeByWith(T$1, t);
}, !0, !0);
var Xi$1 = a("degrade", (t) => t._degradeBy(.5), !0, !0);
var Yi$1 = a("undegradeBy", function(t, e) {
	return e._degradeByWith(T$1.fmap((n) => 1 - n), t);
}, !0, !0);
var Zi$1 = a("undegrade", (t) => t._undegradeBy(.5), !0, !0);
var tu$1 = a("sometimesBy", function(t, e, n) {
	return p(t).fmap((r) => A(n._degradeBy(r), e(n._undegradeBy(1 - r)))).innerJoin();
});
var eu = a("sometimes", function(t, e) {
	return e._sometimesBy(.5, t);
});
var nu = a("someCyclesBy", function(t, e, n) {
	return p(t).fmap((r) => A(n._degradeByWith(T$1._segment(1), r), e(n._degradeByWith(T$1.fmap((s) => 1 - s)._segment(1), 1 - r)))).innerJoin();
});
var ru = a("someCycles", function(t, e) {
	return e._someCyclesBy(.5, t);
});
var su = a("often", function(t, e) {
	return e.sometimesBy(.75, t);
});
var ou = a("rarely", function(t, e) {
	return e.sometimesBy(.25, t);
});
var iu = a("almostNever", function(t, e) {
	return e.sometimesBy(.1, t);
});
var uu = a("almostAlways", function(t, e) {
	return e.sometimesBy(.9, t);
});
var cu = a("never", function(t, e) {
	return e;
});
var au = a("always", function(t, e) {
	return t(e);
});
function ne$1(t) {
	Array.isArray(t) === !1 && (t = [t]);
	const e = Te$1();
	return t.every((n) => {
		const r = Me$1.get(n) ?? n;
		return e[r];
	});
}
var lu = a("whenKey", function(t, e, n) {
	return n.when(ne$1(t), e);
});
var fu = a("keyDown", function(t) {
	return t.fmap(ne$1);
});
var pu = new f(function(t) {
	return [new w(void 0, t.span, t.span.duration)];
});
var Hn$1 = new f(function(t) {
	return [new w(void 0, t.span, t.span.duration.div(t.controls?._cps ?? .5))];
});
var hu = Hn$1;
var Fn$1 = new f(function(t) {
	return [new w(void 0, t.span, h(1).div(t.span.duration))];
});
var du = Fn$1;
var mu = new f(function(t) {
	const e = h(1).div(t.span.duration);
	return [new w(void 0, t.span, Math.log(e) / Math.log(2) + 1)];
});
var yu = C((t) => t.min(1));
var wu = C((t) => h(1).sub(t).max(0));
var gu = a("smooth", (t) => new f((e) => {
	const n = t.query(e);
	if (!n.length) return n;
	const r = n.reduce((i, u) => u.whole.end.gt(i.whole.end) ? u : i);
	let s = [...n, ...t.query(e.withSpan((i) => new g(r.whole.end, r.whole.end)))].sort((i, u) => i.whole.begin.compare(u.whole.begin)).filter((i, u, c) => u === c.length - 1 || i.whole.begin.ne(c[u + 1].whole.begin));
	const o = [];
	for (const i of n) {
		const u = s.find((c) => c.whole.begin.eq(i.whole.end));
		o.push(jn$1(e.span.begin, i, u));
	}
	return o;
}));
function jn$1(t, e, n) {
	let r, s, o;
	Array.isArray(e.value) ? (r = e.value[0], s = e.value[1], o = e.context) : (r = e.value, n === void 0 ? (s = e.value, o = e.context) : (s = Array.isArray(n.value) ? n.value[0] : n.value, o = e.combineContext(n))), typeof r == "string" && (r = $(r)), typeof s == "string" && (s = $(s));
	const i = t.sub(e.whole.begin).div(e.whole.end.sub(e.whole.begin));
	return new w(e.whole, e.part, r + (s - r) * (i.lt(0) ? 0 : i), o);
}
H("🌀 @strudel/pattern loaded 🌀");
globalThis._strudelLoaded && console.warn(`@strudel/pattern was loaded more than once...
This might happen when you have multiple versions of strudel installed. 
Please check with "npm ls @strudel/pattern".`);
globalThis._strudelLoaded = !0;
// ../../node_modules/.pnpm/@strudel+core@1.3.0/node_modules/@strudel/core/dist/index.mjs
var dist_exports = /* @__PURE__ */ __exportAll({
	ClockCollator: () => ir$1,
	Cyclist: () => kp,
	FXr: () => Rl,
	FXrel: () => Nl,
	FXrelease: () => Il,
	Fraction: () => h,
	Hap: () => w,
	Pattern: () => f,
	State: () => W$2,
	TimeSpan: () => g,
	__chooseWith: () => Zt$1,
	__steps: () => z$1,
	_brandBy: () => Xt$1,
	_fitslice: () => Ge$1,
	_irand: () => Yt$1,
	_keyDown: () => ne$1,
	_match: () => Ue$1,
	_mod: () => N,
	_morph: () => Ht$1,
	_polymeterListSteps: () => Xe$1,
	_retime: () => kt,
	_slices: () => St,
	accelerate: () => Ee,
	activeLabel: () => ea,
	ad: () => ll,
	add: () => Tr$1,
	adsr: () => il,
	almostAlways: () => uu,
	almostNever: () => iu,
	always: () => au,
	amp: () => Pe,
	analyze: () => Kn,
	anchor: () => Ea,
	and: () => Kr$1,
	apply: () => Cs$1,
	applyN: () => $e$1,
	ar: () => ul,
	arp: () => fr$1,
	arpWith: () => lr$1,
	arrange: () => yr$1,
	as: () => zl,
	asym: () => mp,
	att: () => Zn,
	attack: () => Hn,
	averageArray: () => fe$1,
	backgroundImage: () => Vp,
	band: () => Er$1,
	bandf: () => co,
	bandq: () => io,
	bank: () => Xn,
	base: () => $o$1,
	base64ToUnicode: () => xe$1,
	bbexpr: () => Oo,
	bbst: () => Bo,
	beat: () => jo$1,
	begin: () => po,
	berlin: () => Gi$1,
	bgain: () => ma,
	binary: () => Ji$1,
	binaryL: () => Ni$1,
	binaryN: () => Tn$1,
	binaryNL: () => Jn$1,
	bind: () => qr$1,
	binshift: () => Oi,
	bite: () => Js$1,
	bjork: () => Uo$1,
	bjorklund: () => It$1,
	blshift: () => Hr$1,
	bmod: () => Fl,
	bor: () => Rr$1,
	bp: () => ao,
	bpa: () => yc,
	bpattack: () => mc,
	bpd: () => _c,
	bpdc: () => Zc,
	bpdecay: () => vc,
	bpdepth: () => Jc,
	bpdepthfreq: () => Gc,
	bpdepthfrequency: () => Kc,
	bpe: () => pc,
	bpenv: () => lc,
	bpf: () => ro,
	bpq: () => lo,
	bpr: () => Pc,
	bprate: () => Uc,
	bprelease: () => Oc,
	bps: () => Cc,
	bpshape: () => Hc,
	bpskew: () => Qc,
	bpsustain: () => jc,
	bpsync: () => Xc,
	brak: () => Ds$1,
	brand: () => Hi$1,
	brandBy: () => Wi$1,
	brshift: () => Fr$1,
	bus: () => fa,
	busgain: () => ha,
	bxor: () => Wr$1,
	bypass: () => go$1,
	byteBeatExpression: () => qo,
	byteBeatStartTime: () => Po,
	calculateSteps: () => cr$1,
	cat: () => Y,
	ccn: () => wl,
	ccv: () => bl,
	ceil: () => ns$1,
	ch: () => Fo,
	channel: () => Zo,
	channels: () => Mo,
	chebyshev: () => bp,
	choose: () => ji$1,
	chooseCycles: () => Ln$1,
	chooseIn: () => Ii$1,
	chooseInWith: () => te$1,
	chooseWith: () => bt$1,
	chop: () => np,
	chord: () => Aa,
	chorus: () => Jn,
	chunk: () => io$1,
	chunkBack: () => ao$1,
	chunkBackInto: () => wo$1,
	chunkInto: () => mo$1,
	chunkback: () => lo$1,
	chunkbackinto: () => yo$1,
	chunkinto: () => ho$1,
	clamp: () => ge$1,
	cleanupUi: () => Wp,
	clip: () => Ui,
	close: () => wu,
	coarse: () => go,
	code2hash: () => rr$1,
	color: () => cl,
	colour: () => rl,
	comb: () => $i,
	compose: () => Xn$1,
	compress: () => as$1,
	compressSpan: () => ls$1,
	compressor: () => Ya,
	compressorAttack: () => si,
	compressorKnee: () => ti,
	compressorRatio: () => ei,
	compressorRelease: () => ni,
	compressspan: () => fs$1,
	constant: () => Yn$1,
	contract: () => rn$1,
	control: () => yl,
	controls: () => Pp,
	cosine: () => gi$1,
	cosine2: () => bi$1,
	cpm: () => xs$1,
	cps: () => Di,
	createClock: () => gp,
	createParam: () => Z,
	createParams: () => al,
	crush: () => bo,
	ctf: () => sc,
	ctlNum: () => gl,
	ctranspose: () => ca,
	cubic: () => fp,
	curry: () => y,
	curve: () => Hi,
	cut: () => Qo,
	cutoff: () => ec,
	cycleStruct: () => Ls$1,
	cycleToSeconds: () => or$1,
	cyclesPer: () => pu,
	cyclestruct: () => zs$1,
	dec: () => Yn,
	decay: () => Qn,
	degrade: () => Xi$1,
	degradeBy: () => Ki$1,
	degradeByWith: () => Ui$1,
	degree: () => na,
	delay: () => vr,
	delayfb: () => Sr$1,
	delayfeedback: () => _r$1,
	delaysync: () => Cr,
	delayt: () => Ar,
	delaytime: () => Tr,
	deltaSlide: () => Zi,
	density: () => li,
	det: () => zr,
	detune: () => $r,
	dfb: () => xr$1,
	dict: () => Ca,
	dictionary: () => ja,
	diode: () => hp,
	dist: () => Ha,
	distort: () => Ga,
	distorttype: () => Qa,
	distortvol: () => Za,
	div: () => zr$1,
	djf: () => kr$1,
	drawLine: () => Le$1,
	drive: () => jo,
	drop: () => tn$1,
	dry: () => Pr,
	ds: () => pl,
	dt: () => jr$1,
	duck: () => Co,
	duckattack: () => zo,
	duckdepth: () => Eo,
	duckonset: () => $o,
	dur: () => Ki,
	duration: () => Ji,
	early: () => Bs$1,
	echo: () => Yl,
	echoWith: () => Ks$1,
	echowith: () => Xs$1,
	eish: () => ei$1,
	end: () => uo,
	enhance: () => Ei,
	env: () => Ml,
	eq: () => Qr$1,
	eqt: () => $r$1,
	errorLogger: () => Bt,
	euclid: () => Go$1,
	euclidLegato: () => Yo$1,
	euclidLegatoRot: () => Zo$1,
	euclidRot: () => Xo$1,
	euclidish: () => ti$1,
	euclidrot: () => Ko$1,
	evalScope: () => _p,
	evaluate: () => xp,
	every: () => As$1,
	expand: () => nn$1,
	expression: () => pi,
	extend: () => en$1,
	fadeInTime: () => Fr,
	fadeOutTime: () => Mr,
	fadeTime: () => Br,
	fanchor: () => Mc,
	fast: () => gs$1,
	fastChunk: () => po$1,
	fastGap: () => ps$1,
	fastcat: () => O,
	fastchunk: () => fo$1,
	fastgap: () => hs$1,
	fft: () => Gn,
	filter: () => vo$1,
	filterWhen: () => qo$1,
	firstOf: () => Ss$1,
	fit: () => ip,
	flatten: () => E,
	floor: () => ts$1,
	flux: () => Ql,
	fluxBy: () => Kl,
	fluxby: () => Gl,
	fm: () => Ye,
	fm1: () => ts,
	fm2: () => es,
	fm3: () => ss,
	fm4: () => ns,
	fm5: () => os,
	fm6: () => cs,
	fm7: () => rs,
	fm8: () => as,
	fmatt: () => js,
	fmatt1: () => Cs,
	fmatt2: () => Es,
	fmatt3: () => $s,
	fmatt4: () => zs,
	fmatt5: () => qs,
	fmatt6: () => Os,
	fmatt7: () => Ps,
	fmatt8: () => Bs,
	fmattack: () => bs,
	fmattack1: () => gs,
	fmattack2: () => ks,
	fmattack3: () => vs,
	fmattack4: () => _s,
	fmattack5: () => Ss,
	fmattack6: () => xs,
	fmattack7: () => Ts,
	fmattack8: () => As,
	fmdec: () => tn,
	fmdec1: () => en,
	fmdec2: () => sn,
	fmdec3: () => nn,
	fmdec4: () => on,
	fmdec5: () => cn,
	fmdec6: () => rn,
	fmdec7: () => an,
	fmdec8: () => ln,
	fmdecay: () => Us,
	fmdecay1: () => Xs,
	fmdecay2: () => Js,
	fmdecay3: () => Ks,
	fmdecay4: () => Gs,
	fmdecay5: () => Hs,
	fmdecay6: () => Zs,
	fmdecay7: () => Qs,
	fmdecay8: () => Ys,
	fme: () => ws,
	fmenv: () => is,
	fmenv1: () => ls,
	fmenv2: () => ps,
	fmenv3: () => us,
	fmenv4: () => ds,
	fmenv5: () => fs,
	fmenv6: () => hs,
	fmenv7: () => ms,
	fmenv8: () => ys,
	fmh: () => Be,
	fmh1: () => Me,
	fmh2: () => Fe,
	fmh3: () => Le,
	fmh4: () => Ie,
	fmh5: () => Ne,
	fmh6: () => Re,
	fmh7: () => Ve,
	fmh8: () => We,
	fmi: () => De,
	fmi1: () => Ue,
	fmi2: () => Xe,
	fmi3: () => Je,
	fmi4: () => Ke,
	fmi5: () => Ge,
	fmi6: () => He,
	fmi7: () => Ze,
	fmi8: () => Qe,
	fmrel: () => Fn,
	fmrel1: () => Ln,
	fmrel2: () => In,
	fmrel3: () => Nn,
	fmrel4: () => Rn,
	fmrel5: () => Vn,
	fmrel6: () => Wn,
	fmrel7: () => Dn,
	fmrel8: () => Un,
	fmrelease: () => Cn,
	fmrelease1: () => En,
	fmrelease2: () => $n,
	fmrelease3: () => zn,
	fmrelease4: () => qn,
	fmrelease5: () => On,
	fmrelease6: () => Pn,
	fmrelease7: () => Bn,
	fmrelease8: () => Mn,
	fmsus: () => gn,
	fmsus1: () => kn,
	fmsus2: () => vn,
	fmsus3: () => _n,
	fmsus4: () => Sn,
	fmsus5: () => xn,
	fmsus6: () => Tn,
	fmsus7: () => An,
	fmsus8: () => jn,
	fmsustain: () => pn,
	fmsustain1: () => un,
	fmsustain2: () => dn,
	fmsustain3: () => fn,
	fmsustain4: () => hn,
	fmsustain5: () => mn,
	fmsustain6: () => yn,
	fmsustain7: () => wn,
	fmsustain8: () => bn,
	fmwave: () => Ms,
	fmwave1: () => Fs,
	fmwave2: () => Ls,
	fmwave3: () => Is,
	fmwave4: () => Ns,
	fmwave5: () => Rs,
	fmwave6: () => Vs,
	fmwave7: () => Ws,
	fmwave8: () => Ds,
	focus: () => ds$1,
	focusSpan: () => ms$1,
	focusspan: () => ys$1,
	fold: () => yp,
	fractionalArgs: () => Zn$1,
	frameRate: () => Mi,
	frames: () => Fi,
	freeze: () => xi,
	freq: () => Lr,
	freqToMidi: () => ae$1,
	fromBipolar: () => ss$1,
	fshift: () => di,
	fshiftnote: () => fi,
	fshiftphase: () => hi,
	ftype: () => Bc,
	func: () => Yr$1,
	fxr: () => Vl,
	gain: () => qe,
	gap: () => U,
	gat: () => Zr,
	gate: () => Hr,
	getAccidentalsOffset: () => ce$1,
	getClockTime: () => gt,
	getControlName: () => V$1,
	getCps: () => Mp,
	getCurrentKeyboardState: () => Te$1,
	getEventOffsetMs: () => $n$1,
	getFreq: () => de$1,
	getFrequency: () => he$1,
	getIsStarted: () => Ip,
	getPattern: () => Fp,
	getPerformanceTimeSeconds: () => ur$1,
	getPlayableNoteValue: () => Kn$1,
	getRandsAtTime: () => R,
	getSchedule: () => Ep,
	getScheduleFunc: () => Lp,
	getSoundIndex: () => Un$1,
	getTime: () => Bp,
	grow: () => Co$1,
	growlist: () => Ao$1,
	gt: () => Ir$1,
	gte: () => Dr$1,
	hard: () => dp,
	harmonic: () => ra,
	hash2code: () => sr$1,
	hbrick: () => Pi,
	hcutoff: () => fr,
	hold: () => oo,
	hours: () => Li,
	hp: () => mr$1,
	hpa: () => hc,
	hpattack: () => fc,
	hpd: () => kc,
	hpdc: () => cr,
	hpdecay: () => gc,
	hpdepth: () => er,
	hpdepthfreq: () => nr,
	hpdepthfrequency: () => sr,
	hpe: () => ic,
	hpenv: () => ac,
	hpf: () => hr$1,
	hpq: () => wr$1,
	hpr: () => qc,
	hprate: () => Yc,
	hprelease: () => zc,
	hps: () => Ac,
	hpshape: () => or,
	hpskew: () => rr,
	hpsustain: () => Tc,
	hpsync: () => tr,
	hresonance: () => yr,
	hsl: () => sp,
	hsla: () => ep,
	hurry: () => Wl,
	i: () => je,
	id: () => D,
	imag: () => Ci,
	inhabit: () => pi$1,
	inhabitmod: () => di$1,
	innerBind: () => kr$2,
	inside: () => vs$1,
	inv: () => js$1,
	invert: () => Fs$1,
	ir: () => Na,
	irand: () => Fi$1,
	irbegin: () => Wa,
	iresponse: () => Ra,
	irspeed: () => Va,
	isControlName: () => Ft,
	isNote: () => ct$1,
	isNoteWithOctave: () => Dn$1,
	isPattern: () => ft$1,
	isaw: () => yt$1,
	isaw2: () => Qt$1,
	isobite: () => Ns$1,
	isquare: () => vn$1,
	isquare2: () => vi$1,
	iter: () => no$1,
	iterBack: () => ro$1,
	iterback: () => so$1,
	itri: () => Si$1,
	itri2: () => Ai$1,
	jux: () => Hl,
	juxBy: () => Dl,
	juxFlip: () => Zl,
	juxFlipBy: () => Xl,
	juxby: () => Ul,
	juxflipby: () => Jl,
	kcutoff: () => wi,
	keep: () => Or$1,
	keepif: () => Mr$1,
	keyAlias: () => Me$1,
	keyDown: () => fu,
	krush: () => yi,
	label: () => sa,
	lastOf: () => ks$1,
	late: () => De$1,
	lbrick: () => Bi,
	lcm: () => F,
	legato: () => Xi,
	leslie: () => Qr,
	lfo: () => Bl,
	linger: () => Ps$1,
	listRange: () => Z$1,
	lock: () => Er,
	log2: () => es$1,
	logKey: () => xt,
	logger: () => H,
	loop: () => fo,
	loopAt: () => cp,
	loopAtCps: () => lp,
	loopBegin: () => ho,
	loopEnd: () => yo,
	loopat: () => rp,
	loopatcps: () => pp,
	loopb: () => mo,
	loope: () => wo,
	lp: () => oc,
	lpa: () => dc,
	lpattack: () => uc,
	lpd: () => bc,
	lpdc: () => Wc,
	lpdecay: () => wc,
	lpdepth: () => Ic,
	lpdepthfreq: () => Rc,
	lpdepthfrequency: () => Nc,
	lpe: () => rc,
	lpenv: () => cc,
	lpf: () => nc,
	lpq: () => gr,
	lpr: () => $c,
	lprate: () => Fc,
	lprelease: () => Ec,
	lps: () => xc,
	lpshape: () => Vc,
	lpskew: () => Dc,
	lpsustain: () => Sc,
	lpsync: () => Lc,
	lrate: () => Yr,
	lsize: () => ta,
	lt: () => jr$2,
	lte: () => Vr$1,
	mapArgs: () => Tt,
	mask: () => gr$1,
	midi2note: () => Gn$1,
	midiToFreq: () => st,
	midibend: () => Al,
	midichan: () => dl,
	midicmd: () => ml,
	midimap: () => fl,
	midiport: () => hl,
	miditouch: () => jl,
	minutes: () => Ii,
	mod: () => Lr$1,
	mode: () => qa,
	morph: () => Io$1,
	mouseX: () => Mi$1,
	mouseY: () => Bi$1,
	mousex: () => Oi$1,
	mousey: () => xi$1,
	mtranspose: () => oa,
	mul: () => Nr$1,
	n: () => Ae,
	nanFallback: () => pe$1,
	ne: () => Gr$1,
	net: () => Ur$1,
	never: () => cu,
	noise: () => pr,
	note: () => Ce,
	noteToMidi: () => $,
	nothing: () => M,
	nrpnn: () => kl,
	nrpv: () => vl,
	nudge: () => la,
	numeralArgs: () => J$1,
	objectMap: () => Be$1,
	oct: () => ua,
	octave: () => pa,
	octaveR: () => ia,
	octaves: () => za,
	octer: () => bi,
	octersub: () => gi,
	octersubsub: () => ki,
	off: () => Vs$1,
	offset: () => $a,
	often: () => su,
	open: () => yu,
	or: () => Xr$1,
	orbit: () => da,
	oschost: () => El,
	oscport: () => $l,
	outerBind: () => Sr$2,
	outside: () => qs$1,
	overgain: () => ya,
	overshape: () => wa,
	pace: () => Ke$1,
	pairs: () => we$1,
	palindrome: () => Us$1,
	pan: () => ba,
	panchor: () => Gr,
	panorient: () => _a,
	panspan: () => ga,
	pansplay: () => ka,
	panwidth: () => va,
	parray: () => Ft$1,
	parseFractional: () => ye$1,
	parseNumeral: () => Mt,
	partials: () => Vo$1,
	patt: () => Nr,
	pattack: () => Ir,
	pcurve: () => Kr,
	pdec: () => Vr,
	pdecay: () => Rr,
	penv: () => Jr,
	per: () => Fn$1,
	perCycle: () => du,
	perlin: () => $i$1,
	perx: () => mu,
	ph: () => Vo,
	phasdp: () => Ho,
	phaser: () => Wo,
	phasercenter: () => Xo,
	phaserdepth: () => Ko,
	phaserrate: () => Ro,
	phasersweep: () => Do,
	phases: () => Do$1,
	phc: () => Jo,
	phd: () => Go,
	phs: () => Uo,
	pick: () => yn$1,
	pickF: () => si$1,
	pickOut: () => ii$1,
	pickReset: () => li$1,
	pickRestart: () => ci$1,
	pickSqueeze: () => hi$1,
	pickmod: () => gn$1,
	pickmodF: () => oi$1,
	pickmodOut: () => ui$1,
	pickmodReset: () => fi$1,
	pickmodRestart: () => ai$1,
	pickmodSqueeze: () => mi$1,
	pipe: () => me$1,
	pitchJump: () => Qi,
	pitchJumpTime: () => Yi,
	ply: () => ws$1,
	plyForEach: () => eo$1,
	plyWith: () => to$1,
	pm: () => mr$2,
	polyBind: () => xr$2,
	polyTouch: () => Cl,
	polymeter: () => mt$1,
	polyrhythm: () => hr$2,
	postgain: () => Oe,
	pow: () => Pr$1,
	pr: () => dr$2,
	prel: () => Xr,
	prelease: () => Ur,
	press: () => Gs$1,
	pressBy: () => $s$1,
	progNum: () => _l,
	psus: () => Dr,
	psustain: () => Wr,
	pure: () => S,
	pw: () => Lo,
	pwrate: () => Io,
	pwsweep: () => No,
	rand: () => T$1,
	rand2: () => Ri$1,
	randL: () => zi$1,
	randcat: () => Vi$1,
	randrun: () => Nn$1,
	range: () => os$1,
	range2: () => us$1,
	rangex: () => is$1,
	rarely: () => ou,
	ratio: () => cs$1,
	rdim: () => Fa,
	real: () => ji,
	ref: () => Fo$1,
	register: () => a,
	registerControl: () => t,
	registerMultiControl: () => j,
	reify: () => p,
	rel: () => no,
	release: () => so,
	removeUndefineds: () => G,
	repeatCycles: () => oo$1,
	repl: () => Np,
	replicate: () => So$1,
	reset_state: () => ni$1,
	reset_timelines: () => mn$1,
	resonance: () => br$1,
	rev: () => Qe$1,
	revv: () => Qs$1,
	rfade: () => Ia,
	rib: () => _o$1,
	ribbon: () => bo$1,
	ring: () => vi,
	ringdf: () => Si,
	ringf: () => _i,
	rlp: () => Ba,
	room: () => Oa,
	roomdim: () => Ma,
	roomfade: () => La,
	roomlp: () => Pa,
	roomsize: () => Da,
	rotate: () => Ot,
	round: () => Zr$1,
	rsize: () => Ja,
	run: () => Mn$1,
	s: () => Lt,
	s_add: () => No$1,
	s_alt: () => Oo$1,
	s_cat: () => Bo$1,
	s_contract: () => Eo$1,
	s_expand: () => Lo$1,
	s_extend: () => Po$1,
	s_polymeter: () => Mo$1,
	s_sub: () => zo$1,
	s_taper: () => To$1,
	s_taperlist: () => Jo$1,
	s_tour: () => Ro$1,
	s_zip: () => Wo$1,
	saw: () => et,
	saw2: () => Dt$1,
	scram: () => qi,
	scramble: () => Pi$1,
	scrub: () => ql,
	scut: () => Yo,
	seconds: () => Ni,
	secondsPer: () => Hn$1,
	seed: () => Ei$1,
	seg: () => Rs$1,
	segment: () => Es$1,
	semitone: () => xa,
	seq: () => qt,
	seqPLoop: () => wr$2,
	sequence: () => P,
	sequenceP: () => je$1,
	set: () => Br$1,
	setClockTime: () => rt,
	setCpsFunc: () => Tp,
	setDefaultJoin: () => pr$1,
	setIsStarted: () => Cp,
	setPattern: () => Ap,
	setScheduleFunc: () => jp,
	setStringParser: () => ar$1,
	setTime: () => ct,
	shape: () => Ka,
	shrink: () => on$1,
	shrinklist: () => sn$1,
	shuffle: () => Li$1,
	signal: () => C,
	silence: () => q,
	sine: () => bn$1,
	sine2: () => $t,
	sinefold: () => wp,
	size: () => Ua,
	slice: () => ft,
	slide: () => Sa,
	slow: () => bs$1,
	slowChunk: () => co$1,
	slowcat: () => j$1,
	slowcatPrime: () => Wt$1,
	slowchunk: () => uo$1,
	smear: () => zi,
	smooth: () => gu,
	soft: () => up,
	sol2note: () => tr$1,
	someCycles: () => ru,
	someCyclesBy: () => nu,
	sometimes: () => eu,
	sometimesBy: () => tu$1,
	songPtr: () => Ri,
	sound: () => It,
	source: () => xe,
	sparsity: () => _s$1,
	speak: () => Rp,
	speed: () => ut,
	sper: () => hu,
	splice: () => ap,
	splitAt: () => Jt$1,
	spread: () => Or,
	square: () => _n$1,
	square2: () => _i$1,
	squeeze: () => yi$1,
	squeezeBind: () => Ar$1,
	squiz: () => ri,
	src: () => Te,
	stack: () => A,
	stackBy: () => Ve$1,
	stackCenter: () => Et,
	stackCentre: () => Rt$1,
	stackLeft: () => Lt$1,
	stackRepeat: () => Ie$1,
	stackRight: () => Pt,
	stackcut: () => tc,
	steady: () => wi$1,
	stepBind: () => Cr$1,
	stepalt: () => Ye$1,
	stepcat: () => B,
	steps: () => Ho$1,
	stepsPerOctave: () => aa,
	stretch: () => oi,
	striate: () => op,
	stringifyValues: () => Nt$1,
	struct: () => br$2,
	strudelScope: () => Pe$1,
	stut: () => tp,
	stutWith: () => Ys$1,
	stutwith: () => Zs$1,
	sub: () => Jr$1,
	superimpose: () => _r$2,
	sus: () => eo,
	sustain: () => to,
	sustainpedal: () => ui,
	swing: () => Hs$1,
	swingBy: () => Ws$1,
	sysex: () => Sl,
	sysexdata: () => Tl,
	sysexid: () => xl,
	sz: () => Xa,
	take: () => Ze$1,
	time: () => Ci$1,
	timeCat: () => an$1,
	timecat: () => xo$1,
	timeline: () => ri$1,
	toBipolar: () => rs$1,
	tokenizeNote: () => oe$1,
	tour: () => un$1,
	transient: () => Ll,
	trem: () => vo,
	tremolo: () => ko,
	tremolodepth: () => So,
	tremolophase: () => To,
	tremoloshape: () => Ao,
	tremoloskew: () => xo,
	tremolosync: () => _o,
	tri: () => qi$1,
	tri2: () => ki$1,
	triode: () => mi,
	tsdelay: () => Ai,
	uid: () => Vi,
	undegrade: () => Zi$1,
	undegradeBy: () => Yi$1,
	unicodeToBase64: () => Ce$1,
	uniq: () => er$1,
	uniqsort: () => nr$1,
	uniqsortr: () => Ae$1,
	unison: () => qr,
	unit: () => ci,
	useRNG: () => Ti$1,
	v: () => lr,
	val: () => Wi,
	valueToMidi: () => Qn$1,
	vel: () => ze,
	velocity: () => $e,
	vib: () => ar,
	vibmod: () => ur,
	vibrato: () => ir,
	vmod: () => dr$1,
	voice: () => Ta,
	vowel: () => ai,
	warp: () => ne,
	warpatt: () => re,
	warpattack: () => ce,
	warpdc: () => ye,
	warpdec: () => ie,
	warpdecay: () => ae,
	warpdepth: () => he,
	warpenv: () => _e,
	warpmode: () => be,
	warprate: () => fe,
	warprel: () => de,
	warprelease: () => ue,
	warpshape: () => me,
	warpskew: () => we,
	warpsus: () => pe,
	warpsustain: () => le,
	warpsync: () => Se,
	waveloss: () => ii,
	wavetablePhaseRand: () => ve,
	wavetablePosition: () => Rt,
	wavetableWarp: () => oe,
	wavetableWarpMode: () => ge,
	wchoose: () => Di$1,
	wchooseCycles: () => En$1,
	when: () => Is$1,
	whenKey: () => lu,
	withSeed: () => zn$1,
	withValue: () => vr$1,
	within: () => ko$1,
	worklet: () => Qo$1,
	wrandcat: () => Qi$1,
	wt: () => Nt,
	wtatt: () => Dt,
	wtattack: () => Wt,
	wtdc: () => ee,
	wtdec: () => Xt,
	wtdecay: () => Ut,
	wtdepth: () => Yt,
	wtenv: () => Vt,
	wtphaserand: () => ke,
	wtrate: () => Zt,
	wtrel: () => Ht,
	wtrelease: () => Gt,
	wtshape: () => te,
	wtskew: () => se,
	wtsus: () => Kt,
	wtsustain: () => Jt,
	wtsync: () => Qt,
	xfade: () => ht,
	xsdelay: () => Ti,
	zcrush: () => sl,
	zdelay: () => nl,
	zip: () => cn$1,
	zipWith: () => at$1,
	zmod: () => el,
	znoise: () => tl,
	zoom: () => Os$1,
	zoomArc: () => Ms$1,
	zoomarc: () => Ts$1,
	zrand: () => Gi,
	zzfx: () => ol
});
function Z(e) {
	let s = Array.isArray(e);
	e = s ? e : [e];
	const n = e[0], o = (r) => {
		let a;
		if (typeof r == "object" && r.value !== void 0 && (a = { ...r }, r = r.value, delete a.value), s && Array.isArray(r)) {
			const l = a || {};
			return r.forEach((i, u) => {
				u < e.length && (l[e[u]] = i);
			}), l;
		} else return a ? (a[n] = r, a) : { [n]: r };
	}, c = function(r, a) {
		return a ? typeof r > "u" ? a.fmap(o) : a.set(p(r).withValue(o)) : p(r).withValue(o);
	};
	return f.prototype[n] = function(r) {
		return c(r, this);
	}, c;
}
var L = /* @__PURE__ */ new Map();
function Ft(e) {
	return L.has(e);
}
function t(e, ...s) {
	const n = Array.isArray(e) ? e[0] : e;
	let o = {};
	return o[n] = Z(e), L.set(n, n), s.forEach((c) => {
		o[c] = o[n], L.set(c, n), f.prototype[c] = f.prototype[n];
	}), o;
}
a("sdbus", function(e, s, n, o) {
	return o[s]("c" + e).withValue((c) => {
		const r = { ...c };
		return r["^" + s] = [e, n], r;
	});
});
function j(e, s, ...n) {
	e = Array.isArray(e) ? e : [e];
	let o = {};
	for (let c = 1; c <= s; c++) {
		let r = [...n], a = [...e];
		if (c === 1) {
			const i = r.map((w) => `${w}1`), u = [`${a[0]}1`];
			r = r.concat(i).concat(u);
		} else r = r.map((i) => `${i}${c}`), a = a.map((i) => `${i}${c}`);
		const l = t(a, ...r);
		o = {
			...o,
			...l
		};
	}
	return o;
}
var { s: Lt, sound: It } = t([
	"s",
	"n",
	"gain"
], "sound"), { wt: Nt, wavetablePosition: Rt } = t("wt", "wavetablePosition"), { wtenv: Vt } = t("wtenv"), { wtattack: Wt, wtatt: Dt } = t("wtattack", "wtatt"), { wtdecay: Ut, wtdec: Xt } = t("wtdecay", "wtdec"), { wtsustain: Jt, wtsus: Kt } = t("wtsustain", "wtsus"), { wtrelease: Gt, wtrel: Ht } = t("wtrelease", "wtrel"), { wtrate: Zt } = t("wtrate"), { wtsync: Qt } = t("wtsync"), { wtdepth: Yt } = t("wtdepth"), { wtshape: te } = t("wtshape"), { wtdc: ee } = t("wtdc"), { wtskew: se } = t("wtskew"), { warp: ne, wavetableWarp: oe } = t("warp", "wavetableWarp"), { warpattack: ce, warpatt: re } = t("warpattack", "warpatt"), { warpdecay: ae, warpdec: ie } = t("warpdecay", "warpdec"), { warpsustain: le, warpsus: pe } = t("warpsustain", "warpsus"), { warprelease: ue, warprel: de } = t("warprelease", "warprel"), { warprate: fe } = t("warprate"), { warpdepth: he } = t("warpdepth"), { warpshape: me } = t("warpshape"), { warpdc: ye } = t("warpdc"), { warpskew: we } = t("warpskew"), { warpmode: be, wavetableWarpMode: ge } = t("warpmode", "wavetableWarpMode"), { wtphaserand: ke, wavetablePhaseRand: ve } = t("wtphaserand", "wavetablePhaseRand"), { warpenv: _e } = t("warpenv"), { warpsync: Se } = t("warpsync"), { source: xe, src: Te } = t("source", "src"), { n: Ae } = t("n"), { i: je } = t("i"), { note: Ce } = t(["note", "n"]), { accelerate: Ee } = t("accelerate"), { velocity: $e, vel: ze } = t("velocity", "vel"), { gain: qe } = t("gain"), { postgain: Oe } = t("postgain"), { amp: Pe } = t("amp"), { fmh: Be, fmh1: Me, fmh2: Fe, fmh3: Le, fmh4: Ie, fmh5: Ne, fmh6: Re, fmh7: Ve, fmh8: We } = j(["fmh", "fmi"], 8, "fmh"), { fmi: De, fmi1: Ue, fmi2: Xe, fmi3: Je, fmi4: Ke, fmi5: Ge, fmi6: He, fmi7: Ze, fmi8: Qe, fm: Ye, fm1: ts, fm2: es, fm3: ss, fm4: ns, fm5: os, fm6: cs, fm7: rs, fm8: as } = j(["fmi", "fmh"], 8, "fm"), { fmenv: is, fmenv1: ls, fmenv2: ps, fmenv3: us, fmenv4: ds, fmenv5: fs, fmenv6: hs, fmenv7: ms, fmenv8: ys, fme: ws } = j("fmenv", 8, "fme"), { fmattack: bs, fmattack1: gs, fmattack2: ks, fmattack3: vs, fmattack4: _s, fmattack5: Ss, fmattack6: xs, fmattack7: Ts, fmattack8: As, fmatt: js, fmatt1: Cs, fmatt2: Es, fmatt3: $s, fmatt4: zs, fmatt5: qs, fmatt6: Os, fmatt7: Ps, fmatt8: Bs } = j("fmattack", 8, "fmatt"), { fmwave: Ms, fmwave1: Fs, fmwave2: Ls, fmwave3: Is, fmwave4: Ns, fmwave5: Rs, fmwave6: Vs, fmwave7: Ws, fmwave8: Ds } = j("fmwave", 8), { fmdecay: Us, fmdecay1: Xs, fmdecay2: Js, fmdecay3: Ks, fmdecay4: Gs, fmdecay5: Hs, fmdecay6: Zs, fmdecay7: Qs, fmdecay8: Ys, fmdec: tn, fmdec1: en, fmdec2: sn, fmdec3: nn, fmdec4: on, fmdec5: cn, fmdec6: rn, fmdec7: an, fmdec8: ln } = j("fmdecay", 8, "fmdec"), { fmsustain: pn, fmsustain1: un, fmsustain2: dn, fmsustain3: fn, fmsustain4: hn, fmsustain5: mn, fmsustain6: yn, fmsustain7: wn, fmsustain8: bn, fmsus: gn, fmsus1: kn, fmsus2: vn, fmsus3: _n, fmsus4: Sn, fmsus5: xn, fmsus6: Tn, fmsus7: An, fmsus8: jn } = j("fmsustain", 8, "fmsus"), { fmrelease: Cn, fmrelease1: En, fmrelease2: $n, fmrelease3: zn, fmrelease4: qn, fmrelease5: On, fmrelease6: Pn, fmrelease7: Bn, fmrelease8: Mn, fmrel: Fn, fmrel1: Ln, fmrel2: In, fmrel3: Nn, fmrel4: Rn, fmrel5: Vn, fmrel6: Wn, fmrel7: Dn, fmrel8: Un } = j("fmrelease", 8, "fmrel");
for (let e = 0; e <= 8; e++) for (let s = 0; s <= 8; s++) t(`fmi${e}${s}`, `fm${e}${s}`);
var { bank: Xn } = t("bank"), { chorus: Jn } = t("chorus"), { analyze: Kn } = t("analyze"), { fft: Gn } = t("fft"), { attack: Hn, att: Zn } = t("attack", "att"), { decay: Qn, dec: Yn } = t("decay", "dec"), { sustain: to, sus: eo } = t("sustain", "sus"), { release: so, rel: no } = t("release", "rel"), { hold: oo } = t("hold"), { bandf: co, bpf: ro, bp: ao } = t([
	"bandf",
	"bandq",
	"bpenv"
], "bpf", "bp"), { bandq: io, bpq: lo } = t("bandq", "bpq"), { begin: po } = t("begin"), { end: uo } = t("end"), { loop: fo } = t("loop"), { loopBegin: ho, loopb: mo } = t("loopBegin", "loopb"), { loopEnd: yo, loope: wo } = t("loopEnd", "loope"), { crush: bo } = t("crush"), { coarse: go } = t("coarse"), { tremolo: ko, trem: vo } = t([
	"tremolo",
	"tremolodepth",
	"tremoloskew",
	"tremolophase"
], "trem"), { tremolosync: _o } = t([
	"tremolosync",
	"tremolodepth",
	"tremoloskew",
	"tremolophase"
], "tremsync"), { tremolodepth: So } = t("tremolodepth", "tremdepth"), { tremoloskew: xo } = t("tremoloskew", "tremskew"), { tremolophase: To } = t("tremolophase", "tremphase"), { tremoloshape: Ao } = t("tremoloshape", "tremshape"), { drive: jo } = t("drive"), { duck: Co } = t("duckorbit", "duck"), { duckdepth: Eo } = t("duckdepth"), { duckonset: $o } = t("duckonset", "duckons"), { duckattack: zo } = t("duckattack", "duckatt", "datt"), { byteBeatExpression: qo, bbexpr: Oo } = t("byteBeatExpression", "bbexpr", "bb"), { byteBeatStartTime: Po, bbst: Bo } = t("byteBeatStartTime", "bbst"), { channels: Mo, ch: Fo } = t("channels", "ch"), { pw: Lo } = t([
	"pw",
	"pwrate",
	"pwsweep"
]), { pwrate: Io } = t("pwrate", "pwr"), { pwsweep: No } = t("pwsweep", "pws"), { phaserrate: Ro, ph: Vo, phaser: Wo } = t([
	"phaserrate",
	"phaserdepth",
	"phasercenter",
	"phasersweep"
], "ph", "phaser"), { phasersweep: Do, phs: Uo } = t("phasersweep", "phs"), { phasercenter: Xo, phc: Jo } = t("phasercenter", "phc"), { phaserdepth: Ko, phd: Go, phasdp: Ho } = t("phaserdepth", "phd", "phasdp"), { channel: Zo } = t("channel"), { cut: Qo } = t("cut"), { scut: Yo, stackcut: tc } = t("scut", "stackCut"), { cutoff: ec, ctf: sc, lpf: nc, lp: oc } = t([
	"cutoff",
	"resonance",
	"lpenv"
], "ctf", "lpf", "lp"), { lpenv: cc, lpe: rc } = t("lpenv", "lpe"), { hpenv: ac, hpe: ic } = t("hpenv", "hpe"), { bpenv: lc, bpe: pc } = t("bpenv", "bpe"), { lpattack: uc, lpa: dc } = t("lpattack", "lpa"), { hpattack: fc, hpa: hc } = t("hpattack", "hpa"), { bpattack: mc, bpa: yc } = t("bpattack", "bpa"), { lpdecay: wc, lpd: bc } = t("lpdecay", "lpd"), { hpdecay: gc, hpd: kc } = t("hpdecay", "hpd"), { bpdecay: vc, bpd: _c } = t("bpdecay", "bpd"), { lpsustain: Sc, lps: xc } = t("lpsustain", "lps"), { hpsustain: Tc, hps: Ac } = t("hpsustain", "hps"), { bpsustain: jc, bps: Cc } = t("bpsustain", "bps"), { lprelease: Ec, lpr: $c } = t("lprelease", "lpr"), { hprelease: zc, hpr: qc } = t("hprelease", "hpr"), { bprelease: Oc, bpr: Pc } = t("bprelease", "bpr"), { ftype: Bc } = t("ftype"), { fanchor: Mc } = t("fanchor"), { lprate: Fc } = t("lprate"), { lpsync: Lc } = t("lpsync"), { lpdepth: Ic } = t("lpdepth"), { lpdepthfrequency: Nc, lpdepthfreq: Rc } = t("lpdepthfrequency", "lpdepthfreq"), { lpshape: Vc } = t("lpshape"), { lpdc: Wc } = t("lpdc"), { lpskew: Dc } = t("lpskew"), { bprate: Uc } = t("bprate"), { bpsync: Xc } = t("bpsync"), { bpdepth: Jc } = t("bpdepth"), { bpdepthfrequency: Kc, bpdepthfreq: Gc } = t("bpdepthfrequency", "bpdepthfreq"), { bpshape: Hc } = t("bpshape"), { bpdc: Zc } = t("bpdc"), { bpskew: Qc } = t("bpskew"), { hprate: Yc } = t("hprate"), { hpsync: tr } = t("hpsync"), { hpdepth: er } = t("hpdepth"), { hpdepthfrequency: sr, hpdepthfreq: nr } = t("hpdepthfrequency", "hpdepthfreq"), { hpshape: or } = t("hpshape"), { hpdc: cr } = t("hpdc"), { hpskew: rr } = t("hpskew"), { vib: ar, vibrato: ir, v: lr } = t(["vib", "vibmod"], "vibrato", "v"), { noise: pr } = t("noise"), { vibmod: ur, vmod: dr$1 } = t(["vibmod", "vib"], "vmod"), { hcutoff: fr, hpf: hr$1, hp: mr$1 } = t([
	"hcutoff",
	"hresonance",
	"hpenv"
], "hpf", "hp"), { hresonance: yr, hpq: wr$1 } = t("hresonance", "hpq"), { resonance: br$1, lpq: gr } = t("resonance", "lpq"), { djf: kr$1 } = t("djf"), { delay: vr } = t([
	"delay",
	"delaytime",
	"delayfeedback"
]), { delayfeedback: _r$1, delayfb: Sr$1, dfb: xr$1 } = t("delayfeedback", "delayfb", "dfb"), { delaytime: Tr, delayt: Ar, dt: jr$1 } = t("delaytime", "delayt", "dt"), { delaysync: Cr } = t("delaysync", "delays", "ds"), { lock: Er } = t("lock"), { detune: $r, det: zr } = t("detune", "det"), { unison: qr } = t("unison"), { spread: Or } = t("spread"), { dry: Pr } = t("dry"), { fadeTime: Br, fadeOutTime: Mr } = t("fadeTime", "fadeOutTime"), { fadeInTime: Fr } = t("fadeInTime"), { freq: Lr } = t("freq"), { pattack: Ir, patt: Nr } = t("pattack", "patt"), { pdecay: Rr, pdec: Vr } = t("pdecay", "pdec"), { psustain: Wr, psus: Dr } = t("psustain", "psus"), { prelease: Ur, prel: Xr } = t("prelease", "prel"), { penv: Jr } = t("penv"), { pcurve: Kr } = t("pcurve"), { panchor: Gr } = t("panchor"), { gate: Hr, gat: Zr } = t("gate", "gat"), { leslie: Qr } = t("leslie"), { lrate: Yr } = t("lrate"), { lsize: ta } = t("lsize"), { activeLabel: ea } = t("activeLabel"), { label: sa } = t(["label", "activeLabel"]), { degree: na } = t("degree"), { mtranspose: oa } = t("mtranspose"), { ctranspose: ca } = t("ctranspose"), { harmonic: ra } = t("harmonic"), { stepsPerOctave: aa } = t("stepsPerOctave"), { octaveR: ia } = t("octaveR"), { nudge: la } = t("nudge"), { octave: pa, oct: ua } = t("octave", "oct"), { orbit: da } = t("orbit", "o"), { bus: fa } = t("bus"), { busgain: ha, bgain: ma } = t("busgain", "bgain"), { overgain: ya } = t("overgain"), { overshape: wa } = t("overshape"), { pan: ba } = t("pan"), { panspan: ga } = t("panspan"), { pansplay: ka } = t("pansplay"), { panwidth: va } = t("panwidth"), { panorient: _a } = t("panorient"), { slide: Sa } = t("slide"), { semitone: xa } = t("semitone"), { voice: Ta } = t("voice"), { chord: Aa } = t("chord"), { dictionary: ja, dict: Ca } = t("dictionary", "dict"), { anchor: Ea } = t("anchor"), { offset: $a } = t("offset"), { octaves: za } = t("octaves"), { mode: qa } = t(["mode", "anchor"]), { room: Oa } = t(["room", "size"]), { roomlp: Pa, rlp: Ba } = t("roomlp", "rlp"), { roomdim: Ma, rdim: Fa } = t("roomdim", "rdim"), { roomfade: La, rfade: Ia } = t("roomfade", "rfade"), { ir: Na, iresponse: Ra } = t(["ir", "i"], "iresponse"), { irspeed: Va } = t("irspeed"), { irbegin: Wa } = t("irbegin"), { roomsize: Da, size: Ua, sz: Xa, rsize: Ja } = t("roomsize", "size", "sz", "rsize"), { shape: Ka } = t(["shape", "shapevol"]), { distort: Ga, dist: Ha } = t([
	"distort",
	"distortvol",
	"distorttype"
], "dist"), { distortvol: Za } = t("distortvol", "distvol"), { distorttype: Qa } = t("distorttype", "disttype"), { compressor: Ya } = t([
	"compressor",
	"compressorRatio",
	"compressorKnee",
	"compressorAttack",
	"compressorRelease"
]), { compressorKnee: ti } = t("compressorKnee"), { compressorRatio: ei } = t("compressorRatio"), { compressorAttack: si } = t("compressorAttack"), { compressorRelease: ni } = t("compressorRelease"), { speed: ut } = t("speed"), { stretch: oi } = t("stretch"), { unit: ci } = t("unit"), { squiz: ri } = t("squiz"), { vowel: ai } = t("vowel"), { waveloss: ii } = t("waveloss"), { density: li } = t("density"), { expression: pi } = t("expression"), { sustainpedal: ui } = t("sustainpedal"), { fshift: di } = t("fshift"), { fshiftnote: fi } = t("fshiftnote"), { fshiftphase: hi } = t("fshiftphase"), { triode: mi } = t("triode"), { krush: yi } = t("krush"), { kcutoff: wi } = t("kcutoff"), { octer: bi } = t("octer"), { octersub: gi } = t("octersub"), { octersubsub: ki } = t("octersubsub"), { ring: vi } = t("ring"), { ringf: _i } = t("ringf"), { ringdf: Si } = t("ringdf"), { freeze: xi } = t("freeze"), { xsdelay: Ti } = t("xsdelay"), { tsdelay: Ai } = t("tsdelay"), { real: ji } = t("real"), { imag: Ci } = t("imag"), { enhance: Ei } = t("enhance"), { comb: $i } = t("comb"), { smear: zi } = t("smear"), { scram: qi } = t("scram"), { binshift: Oi } = t("binshift"), { hbrick: Pi } = t("hbrick"), { lbrick: Bi } = t("lbrick"), { frameRate: Mi } = t("frameRate"), { frames: Fi } = t("frames"), { hours: Li } = t("hours"), { minutes: Ii } = t("minutes"), { seconds: Ni } = t("seconds"), { songPtr: Ri } = t("songPtr"), { uid: Vi } = t("uid"), { val: Wi } = t("val"), { cps: Di } = t("cps"), { clip: Ui, legato: Xi } = t("clip", "legato"), { duration: Ji, dur: Ki } = t("duration", "dur"), { zrand: Gi } = t("zrand"), { curve: Hi } = t("curve"), { deltaSlide: Zi } = t("deltaSlide"), { pitchJump: Qi } = t("pitchJump"), { pitchJumpTime: Yi } = t("pitchJumpTime"), { znoise: tl } = t("znoise"), { zmod: el } = t("zmod"), { zcrush: sl } = t("zcrush"), { zdelay: nl } = t("zdelay"), { zzfx: ol } = t("zzfx"), { color: cl, colour: rl } = t(["color", "colour"]);
var al = (...e) => e.reduce((s, n) => Object.assign(s, { [n]: Z(n) }), {});
var il = a("adsr", (e, s) => {
	e = Array.isArray(e) ? e : [e];
	const [n, o, c, r] = e;
	return s.set({
		attack: n,
		decay: o,
		sustain: c,
		release: r
	});
}), ll = a("ad", (e, s) => {
	e = Array.isArray(e) ? e : [e];
	const [n, o = n] = e;
	return s.attack(n).decay(o);
}), pl = a("ds", (e, s) => {
	e = Array.isArray(e) ? e : [e];
	const [n, o = 0] = e;
	return s.set({
		decay: n,
		sustain: o
	});
}), ul = a("ar", (e, s) => {
	e = Array.isArray(e) ? e : [e];
	const [n, o = n] = e;
	return s.set({
		attack: n,
		release: o
	});
}), { midichan: dl } = t("midichan"), { midimap: fl } = t("midimap"), { midiport: hl } = t("midiport"), { midicmd: ml } = t("midicmd"), yl = a("control", (e, s) => {
	if (!Array.isArray(e)) throw new Error("control expects an array of [ccn, ccv]");
	const [n, o] = e;
	return s.ccn(n).ccv(o);
}), { ccn: wl } = t("ccn"), { ccv: bl } = t("ccv"), { ctlNum: gl } = t("ctlNum"), { nrpnn: kl } = t("nrpnn"), { nrpv: vl } = t("nrpv"), { progNum: _l } = t("progNum"), Sl = a("sysex", (e, s) => {
	if (!Array.isArray(e)) throw new Error("sysex expects an array of [id, data]");
	const [n, o] = e;
	return s.sysexid(n).sysexdata(o);
}), { sysexid: xl } = t("sysexid"), { sysexdata: Tl } = t("sysexdata"), { midibend: Al } = t("midibend"), { miditouch: jl } = t("miditouch"), { polyTouch: Cl } = t("polyTouch"), { oschost: El } = t("oschost"), { oscport: $l } = t("oscport"), V$1 = (e) => L.has(e) ? L.get(e) : e, zl = a("as", (e, s) => (e = Array.isArray(e) ? e : [e], s.fmap((n) => {
	n = Array.isArray(n) ? n : [n];
	const o = [];
	for (let c = 0; c < e.length; ++c) n[c] !== void 0 && o.push([V$1(e[c]), n[c]]);
	return Object.fromEntries(o);
}))), ql = a("scrub", (e, s) => e.outerBind((n) => {
	Array.isArray(n) || (n = [n]);
	const [o, c = 1] = n;
	return s.begin(o).mul(ut(c)).clip(1);
}), !1), X = /* @__PURE__ */ new Map(), Ol = (e, s, ...n) => {
	const o = X.get(e) ?? /* @__PURE__ */ new Map(), c = /* @__PURE__ */ new Set([s, ...n]);
	for (const r of c) o.set(String(r).toLowerCase(), s);
	X.set(e, o);
}, Q = (e, s = []) => {
	for (const [n, ...o] of s) Ol(e, n, ...o);
}, Pl = (e, s) => {
	const n = X.get(e);
	return n ? n.get(String(s).toLowerCase()) ?? s : s;
};
Q("lfo", [
	["control", "c"],
	["subControl", "sc"],
	["rate", "r"],
	[
		"depth",
		"dep",
		"dr"
	],
	["depthabs", "da"],
	["dcoffset", "dc"],
	["shape", "sh"],
	["skew", "sk"],
	["curve", "cu"],
	["sync", "s"],
	["retrig", "rt"],
	["fxi"]
]);
Q("env", [
	["control", "c"],
	["subControl", "sc"],
	[
		"attack",
		"att",
		"a"
	],
	[
		"decay",
		"dec",
		"d"
	],
	[
		"sustain",
		"sus",
		"s"
	],
	[
		"release",
		"rel",
		"r"
	],
	[
		"depth",
		"dep",
		"dr"
	],
	["depthabs", "da"],
	["acurve", "ac"],
	["dcurve", "dc"],
	["rcurve", "rc"],
	["fxi"]
]);
Q("bmod", [
	["bus", "b"],
	["control", "c"],
	["subControl", "sc"],
	[
		"depth",
		"dep",
		"dr"
	],
	["depthabs", "da"],
	["dc"],
	["fxi"]
]);
f.prototype.modulate = function(e, s, n) {
	s = {
		control: void 0,
		...s
	};
	const o = [
		"lfo",
		"env",
		"bmod"
	];
	if (!o.includes(e)) return H(`[core] Modulation type ${e} not found. Please use one of 'lfo', 'env', 'bmod'`), this;
	let c = this, r;
	c = c.fmap((a) => (l) => ({
		v: a,
		id: l
	})).appLeft(p(n));
	for (const [a, l] of Object.entries(s)) {
		const i = Pl(e, a), u = p(l);
		c = c.fmap(({ v: w, id: m }) => (_) => {
			if (r === void 0) {
				let S = V$1(Object.keys(w).at(-1));
				o.includes(S) && (S = `${S}_${[...w[S].__ids].at(-1)}`), r = S;
			}
			w[e] ??= { __ids: /* @__PURE__ */ new Set() };
			const k = w[e];
			return m ??= k.__ids.size, k[m] ??= { control: r }, k.__ids.add(m), _ === void 0 ? {
				v: w,
				id: m
			} : (i === "control" || i === "subControl" ? k[m][i] = V$1(_) : k[m][i] = _, {
				v: w,
				id: m
			});
		}).appLeft(u);
	}
	return c.fmap(({ v: a }) => a);
};
f.prototype.lfo = function(e, s) {
	return this.modulate("lfo", e, s);
};
var Bl = (e) => S({}).lfo(e);
f.prototype.env = function(e, s) {
	return this.modulate("env", e, s);
};
var Ml = (e) => S({}).env(e);
f.prototype.bmod = function(e, s) {
	return this.modulate("bmod", e, s);
};
var Fl = (e) => S({}).bmod(e), { transient: Ll } = t(["transient", "transsustain"]), { FXrelease: Il, FXrel: Nl, FXr: Rl, fxr: Vl } = t("FXrelease", "FXrel", "FXr", "fxr"), Wl = a("hurry", function(e, s) {
	return s._fast(e).mul(S({ speed: e }));
}), { juxBy: Dl, juxby: Ul } = a(["juxBy", "juxby"], function(e, s, n) {
	e /= 2;
	const o = function(a, l, i) {
		return l in a ? a[l] : i;
	}, c = n.withValue((a) => Object.assign({}, a, { pan: o(a, "pan", .5) - e })), r = s(n.withValue((a) => Object.assign({}, a, { pan: o(a, "pan", .5) + e })));
	return A(c, r).setSteps(z$1 ? F(c._steps, r._steps) : void 0);
}), { juxFlipBy: Xl, juxflipby: Jl, fluxBy: Kl, fluxby: Gl } = a([
	"juxFlipBy",
	"juxflipby",
	"fluxBy",
	"fluxby"
], function(e, s, n) {
	return n.juxBy(j$1(e, -e), s);
}), Hl = a("jux", function(e, s) {
	return s._juxBy(1, e, s);
}), { juxFlip: Zl, flux: Ql } = a([
	"juxFlip",
	"juxflip",
	"flux"
], function(e, s) {
	return s._juxFlipBy(1, e, s);
}), Yl = a("echo", function(e, s, n, o) {
	return o._echoWith(e, s, (c, r) => c.gain(Math.pow(n, r)));
}), tp = a("stut", function(e, s, n, o) {
	return o._echoWith(e, n, (c, r) => c.gain(Math.pow(s, r)));
}), ep = a("hsla", (e, s, n, o, c) => c.color(`hsla(${e}turn,${s * 100}%,${n * 100}%,${o})`)), sp = a("hsl", (e, s, n, o) => o.color(`hsl(${e}turn,${s * 100}%,${n * 100}%)`)), np = a("chop", function(e, s) {
	const o = Array.from({ length: e }, (a, l) => l).map((a) => ({
		begin: a / e,
		end: (a + 1) / e
	})), c = function(a, l) {
		if ("begin" in a && "end" in a && a.begin !== void 0 && a.end !== void 0) {
			const i = a.end - a.begin;
			l = {
				begin: a.begin + l.begin * i,
				end: a.begin + l.end * i
			};
		}
		return Object.assign({}, a, l);
	}, r = function(a) {
		return P(o.map((l) => c(a, l)));
	};
	return s.squeezeBind(r).setSteps(z$1 ? h(e).mulmaybe(s._steps) : void 0);
}), op = a("striate", function(e, s) {
	const c = j$1(...Array.from({ length: e }, (r, a) => a).map((r) => ({
		begin: r / e,
		end: (r + 1) / e
	})));
	return s.set(c)._fast(e).setSteps(z$1 ? h(e).mulmaybe(s._steps) : void 0);
}), dt = function(e, s, n = .5) {
	return s.speed(1 / e * n).unit("c").slow(e);
}, { loopAt: cp, loopat: rp } = a(["loopAt", "loopat"], function(e, s) {
	return new f((o) => dt(e, s, o.controls._cps).query(o), s._steps ? s._steps.div(e) : void 0);
}), ft = a("slice", function(e, s, n) {
	return e.innerBind((o) => s.outerBind((c) => n.outerBind((r) => {
		r = r instanceof Object ? r : { s: r };
		return S({
			begin: Array.isArray(o) ? o[c] : c / o,
			end: Array.isArray(o) ? o[c + 1] : (c + 1) / o,
			_slices: o,
			...r
		});
	}))).setSteps(s._steps);
}, !1), ap = a("splice", function(e, s, n) {
	const o = ft(e, s, n);
	return new f((c) => {
		const r = c.controls._cps || 1;
		return o.query(c).map((l) => l.withValue((i) => ({
			speed: r / i._slices / l.whole.duration * (i.speed || 1),
			unit: "c",
			...i
		})));
	}).setSteps(s._steps);
}, !1), ip = a("fit", (e) => e.withHaps((s, n) => s.map((o) => o.withValue((c) => {
	const r = ("end" in c ? c.end : 1) - ("begin" in c ? c.begin : 0);
	return {
		...c,
		speed: (n.controls._cps || 1) / o.whole.duration * r,
		unit: "c"
	};
})))), { loopAtCps: lp, loopatcps: pp } = a(["loopAtCps", "loopatcps"], function(e, s, n) {
	return dt(e, n, s);
});
var ot = (e) => e < .5 ? 1 : 1 - (e - .5) / .5;
var ht = (e, s, n) => {
	s = p(s), e = p(e), n = p(n);
	let o = s.fmap((r) => ({ gain: ot(r) })), c = s.fmap((r) => ({ gain: ot(1 - r) }));
	return A(e.mul(o), n.mul(c));
};
f.prototype.xfade = function(e, s) {
	return ht(this, e, s);
};
var z = function(e) {
	const s = function(n, o) {
		const c = p(n).fmap((r) => Array.isArray(r) ? [...r, e] : [
			r,
			1,
			e
		]);
		return o ? o.distort(c) : S({}).distort(c);
	};
	return f.prototype[e] = function(n) {
		return s(n, this);
	}, s;
};
var up = z("soft");
var dp = z("hard");
var fp = z("cubic");
var hp = z("diode");
var mp = z("asym");
var yp = z("fold");
var wp = z("sinefold");
var bp = z("chebyshev");
var Pp = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ Object.defineProperty({
	__proto__: null,
	FXr: Rl,
	FXrel: Nl,
	FXrelease: Il,
	accelerate: Ee,
	activeLabel: ea,
	ad: ll,
	adsr: il,
	amp: Pe,
	analyze: Kn,
	anchor: Ea,
	ar: ul,
	as: zl,
	asym: mp,
	att: Zn,
	attack: Hn,
	bandf: co,
	bandq: io,
	bank: Xn,
	bbexpr: Oo,
	bbst: Bo,
	begin: po,
	bgain: ma,
	binshift: Oi,
	bmod: Fl,
	bp: ao,
	bpa: yc,
	bpattack: mc,
	bpd: _c,
	bpdc: Zc,
	bpdecay: vc,
	bpdepth: Jc,
	bpdepthfreq: Gc,
	bpdepthfrequency: Kc,
	bpe: pc,
	bpenv: lc,
	bpf: ro,
	bpq: lo,
	bpr: Pc,
	bprate: Uc,
	bprelease: Oc,
	bps: Cc,
	bpshape: Hc,
	bpskew: Qc,
	bpsustain: jc,
	bpsync: Xc,
	bus: fa,
	busgain: ha,
	byteBeatExpression: qo,
	byteBeatStartTime: Po,
	ccn: wl,
	ccv: bl,
	ch: Fo,
	channel: Zo,
	channels: Mo,
	chebyshev: bp,
	chop: np,
	chord: Aa,
	chorus: Jn,
	clip: Ui,
	coarse: go,
	color: cl,
	colour: rl,
	comb: $i,
	compressor: Ya,
	compressorAttack: si,
	compressorKnee: ti,
	compressorRatio: ei,
	compressorRelease: ni,
	control: yl,
	cps: Di,
	createParam: Z,
	createParams: al,
	crush: bo,
	ctf: sc,
	ctlNum: gl,
	ctranspose: ca,
	cubic: fp,
	curve: Hi,
	cut: Qo,
	cutoff: ec,
	dec: Yn,
	decay: Qn,
	degree: na,
	delay: vr,
	delayfb: Sr$1,
	delayfeedback: _r$1,
	delaysync: Cr,
	delayt: Ar,
	delaytime: Tr,
	deltaSlide: Zi,
	density: li,
	det: zr,
	detune: $r,
	dfb: xr$1,
	dict: Ca,
	dictionary: ja,
	diode: hp,
	dist: Ha,
	distort: Ga,
	distorttype: Qa,
	distortvol: Za,
	djf: kr$1,
	drive: jo,
	dry: Pr,
	ds: pl,
	dt: jr$1,
	duck: Co,
	duckattack: zo,
	duckdepth: Eo,
	duckonset: $o,
	dur: Ki,
	duration: Ji,
	echo: Yl,
	end: uo,
	enhance: Ei,
	env: Ml,
	expression: pi,
	fadeInTime: Fr,
	fadeOutTime: Mr,
	fadeTime: Br,
	fanchor: Mc,
	fft: Gn,
	fit: ip,
	flux: Ql,
	fluxBy: Kl,
	fluxby: Gl,
	fm: Ye,
	fm1: ts,
	fm2: es,
	fm3: ss,
	fm4: ns,
	fm5: os,
	fm6: cs,
	fm7: rs,
	fm8: as,
	fmatt: js,
	fmatt1: Cs,
	fmatt2: Es,
	fmatt3: $s,
	fmatt4: zs,
	fmatt5: qs,
	fmatt6: Os,
	fmatt7: Ps,
	fmatt8: Bs,
	fmattack: bs,
	fmattack1: gs,
	fmattack2: ks,
	fmattack3: vs,
	fmattack4: _s,
	fmattack5: Ss,
	fmattack6: xs,
	fmattack7: Ts,
	fmattack8: As,
	fmdec: tn,
	fmdec1: en,
	fmdec2: sn,
	fmdec3: nn,
	fmdec4: on,
	fmdec5: cn,
	fmdec6: rn,
	fmdec7: an,
	fmdec8: ln,
	fmdecay: Us,
	fmdecay1: Xs,
	fmdecay2: Js,
	fmdecay3: Ks,
	fmdecay4: Gs,
	fmdecay5: Hs,
	fmdecay6: Zs,
	fmdecay7: Qs,
	fmdecay8: Ys,
	fme: ws,
	fmenv: is,
	fmenv1: ls,
	fmenv2: ps,
	fmenv3: us,
	fmenv4: ds,
	fmenv5: fs,
	fmenv6: hs,
	fmenv7: ms,
	fmenv8: ys,
	fmh: Be,
	fmh1: Me,
	fmh2: Fe,
	fmh3: Le,
	fmh4: Ie,
	fmh5: Ne,
	fmh6: Re,
	fmh7: Ve,
	fmh8: We,
	fmi: De,
	fmi1: Ue,
	fmi2: Xe,
	fmi3: Je,
	fmi4: Ke,
	fmi5: Ge,
	fmi6: He,
	fmi7: Ze,
	fmi8: Qe,
	fmrel: Fn,
	fmrel1: Ln,
	fmrel2: In,
	fmrel3: Nn,
	fmrel4: Rn,
	fmrel5: Vn,
	fmrel6: Wn,
	fmrel7: Dn,
	fmrel8: Un,
	fmrelease: Cn,
	fmrelease1: En,
	fmrelease2: $n,
	fmrelease3: zn,
	fmrelease4: qn,
	fmrelease5: On,
	fmrelease6: Pn,
	fmrelease7: Bn,
	fmrelease8: Mn,
	fmsus: gn,
	fmsus1: kn,
	fmsus2: vn,
	fmsus3: _n,
	fmsus4: Sn,
	fmsus5: xn,
	fmsus6: Tn,
	fmsus7: An,
	fmsus8: jn,
	fmsustain: pn,
	fmsustain1: un,
	fmsustain2: dn,
	fmsustain3: fn,
	fmsustain4: hn,
	fmsustain5: mn,
	fmsustain6: yn,
	fmsustain7: wn,
	fmsustain8: bn,
	fmwave: Ms,
	fmwave1: Fs,
	fmwave2: Ls,
	fmwave3: Is,
	fmwave4: Ns,
	fmwave5: Rs,
	fmwave6: Vs,
	fmwave7: Ws,
	fmwave8: Ds,
	fold: yp,
	frameRate: Mi,
	frames: Fi,
	freeze: xi,
	freq: Lr,
	fshift: di,
	fshiftnote: fi,
	fshiftphase: hi,
	ftype: Bc,
	fxr: Vl,
	gain: qe,
	gat: Zr,
	gate: Hr,
	getControlName: V$1,
	hard: dp,
	harmonic: ra,
	hbrick: Pi,
	hcutoff: fr,
	hold: oo,
	hours: Li,
	hp: mr$1,
	hpa: hc,
	hpattack: fc,
	hpd: kc,
	hpdc: cr,
	hpdecay: gc,
	hpdepth: er,
	hpdepthfreq: nr,
	hpdepthfrequency: sr,
	hpe: ic,
	hpenv: ac,
	hpf: hr$1,
	hpq: wr$1,
	hpr: qc,
	hprate: Yc,
	hprelease: zc,
	hps: Ac,
	hpshape: or,
	hpskew: rr,
	hpsustain: Tc,
	hpsync: tr,
	hresonance: yr,
	hsl: sp,
	hsla: ep,
	hurry: Wl,
	i: je,
	imag: Ci,
	ir: Na,
	irbegin: Wa,
	iresponse: Ra,
	irspeed: Va,
	isControlName: Ft,
	jux: Hl,
	juxBy: Dl,
	juxFlip: Zl,
	juxFlipBy: Xl,
	juxby: Ul,
	juxflipby: Jl,
	kcutoff: wi,
	krush: yi,
	label: sa,
	lbrick: Bi,
	legato: Xi,
	leslie: Qr,
	lfo: Bl,
	lock: Er,
	loop: fo,
	loopAt: cp,
	loopAtCps: lp,
	loopBegin: ho,
	loopEnd: yo,
	loopat: rp,
	loopatcps: pp,
	loopb: mo,
	loope: wo,
	lp: oc,
	lpa: dc,
	lpattack: uc,
	lpd: bc,
	lpdc: Wc,
	lpdecay: wc,
	lpdepth: Ic,
	lpdepthfreq: Rc,
	lpdepthfrequency: Nc,
	lpe: rc,
	lpenv: cc,
	lpf: nc,
	lpq: gr,
	lpr: $c,
	lprate: Fc,
	lprelease: Ec,
	lps: xc,
	lpshape: Vc,
	lpskew: Dc,
	lpsustain: Sc,
	lpsync: Lc,
	lrate: Yr,
	lsize: ta,
	midibend: Al,
	midichan: dl,
	midicmd: ml,
	midimap: fl,
	midiport: hl,
	miditouch: jl,
	minutes: Ii,
	mode: qa,
	mtranspose: oa,
	n: Ae,
	noise: pr,
	note: Ce,
	nrpnn: kl,
	nrpv: vl,
	nudge: la,
	oct: ua,
	octave: pa,
	octaveR: ia,
	octaves: za,
	octer: bi,
	octersub: gi,
	octersubsub: ki,
	offset: $a,
	orbit: da,
	oschost: El,
	oscport: $l,
	overgain: ya,
	overshape: wa,
	pan: ba,
	panchor: Gr,
	panorient: _a,
	panspan: ga,
	pansplay: ka,
	panwidth: va,
	patt: Nr,
	pattack: Ir,
	pcurve: Kr,
	pdec: Vr,
	pdecay: Rr,
	penv: Jr,
	ph: Vo,
	phasdp: Ho,
	phaser: Wo,
	phasercenter: Xo,
	phaserdepth: Ko,
	phaserrate: Ro,
	phasersweep: Do,
	phc: Jo,
	phd: Go,
	phs: Uo,
	pitchJump: Qi,
	pitchJumpTime: Yi,
	polyTouch: Cl,
	postgain: Oe,
	prel: Xr,
	prelease: Ur,
	progNum: _l,
	psus: Dr,
	psustain: Wr,
	pw: Lo,
	pwrate: Io,
	pwsweep: No,
	rdim: Fa,
	real: ji,
	registerControl: t,
	registerMultiControl: j,
	rel: no,
	release: so,
	resonance: br$1,
	rfade: Ia,
	ring: vi,
	ringdf: Si,
	ringf: _i,
	rlp: Ba,
	room: Oa,
	roomdim: Ma,
	roomfade: La,
	roomlp: Pa,
	roomsize: Da,
	rsize: Ja,
	s: Lt,
	scram: qi,
	scrub: ql,
	scut: Yo,
	seconds: Ni,
	semitone: xa,
	shape: Ka,
	sinefold: wp,
	size: Ua,
	slice: ft,
	slide: Sa,
	smear: zi,
	soft: up,
	songPtr: Ri,
	sound: It,
	source: xe,
	speed: ut,
	splice: ap,
	spread: Or,
	squiz: ri,
	src: Te,
	stackcut: tc,
	stepsPerOctave: aa,
	stretch: oi,
	striate: op,
	stut: tp,
	sus: eo,
	sustain: to,
	sustainpedal: ui,
	sysex: Sl,
	sysexdata: Tl,
	sysexid: xl,
	sz: Xa,
	transient: Ll,
	trem: vo,
	tremolo: ko,
	tremolodepth: So,
	tremolophase: To,
	tremoloshape: Ao,
	tremoloskew: xo,
	tremolosync: _o,
	triode: mi,
	tsdelay: Ai,
	uid: Vi,
	unison: qr,
	unit: ci,
	v: lr,
	val: Wi,
	vel: ze,
	velocity: $e,
	vib: ar,
	vibmod: ur,
	vibrato: ir,
	vmod: dr$1,
	voice: Ta,
	vowel: ai,
	warp: ne,
	warpatt: re,
	warpattack: ce,
	warpdc: ye,
	warpdec: ie,
	warpdecay: ae,
	warpdepth: he,
	warpenv: _e,
	warpmode: be,
	warprate: fe,
	warprel: de,
	warprelease: ue,
	warpshape: me,
	warpskew: we,
	warpsus: pe,
	warpsustain: le,
	warpsync: Se,
	waveloss: ii,
	wavetablePhaseRand: ve,
	wavetablePosition: Rt,
	wavetableWarp: oe,
	wavetableWarpMode: ge,
	wt: Nt,
	wtatt: Dt,
	wtattack: Wt,
	wtdc: ee,
	wtdec: Xt,
	wtdecay: Ut,
	wtdepth: Yt,
	wtenv: Vt,
	wtphaserand: ke,
	wtrate: Zt,
	wtrel: Ht,
	wtrelease: Gt,
	wtshape: te,
	wtskew: se,
	wtsus: Kt,
	wtsustain: Jt,
	wtsync: Qt,
	xfade: ht,
	xsdelay: Ti,
	zcrush: sl,
	zdelay: nl,
	zmod: el,
	znoise: tl,
	zrand: Gi,
	zzfx: ol
}, Symbol.toStringTag, { value: "Module" }));
function gp(e, s, n = .05, o = .1, c = .1, r = globalThis.setInterval, a = globalThis.clearInterval, l = !0) {
	let i = 0, u = 0, w = 1e4, m = .01;
	const _ = (d) => n = d(n);
	c = c || o / 2;
	const k = () => {
		const d = e(), v = d + o + c;
		for (u === 0 && (u = d + m); u < v;) u = l ? Math.round(u * w) / w : u, s(u, n, i, d), u += n, i++;
	};
	let S;
	const C = () => {
		y(), k(), S = r(k, o * 1e3);
	}, y = () => {
		S !== void 0 && a(S), S = void 0;
	};
	return {
		setDuration: _,
		start: C,
		stop: () => {
			i = 0, u = 0, y();
		},
		pause: () => y(),
		duration: n,
		interval: o,
		getPhase: () => u,
		minLatency: m
	};
}
var kp = class {
	constructor({ interval: s, onSchedule: n, onTrigger: o, onToggle: c, onError: r, getTime: a, latency: l = .1, setInterval: i, clearInterval: u, beforeStart: w }) {
		if (o) throw new Error("onTrigger has been dropped. use onSchedule(hap, time, cps) instead, see https://codeberg.org/uzu/strudel/pulls/2138");
		this.started = !1, this.beforeStart = w, this.cps = .5, this.checkpoint = {
			cycles: 0,
			seconds: 0
		}, this.num_ticks_since_checkpoint = 0, this.lastTick = 0, this.lastBegin = 0, this.lastEnd = 0, this.getTime = a, this.onToggle = c, this.latency = l, this.clock = gp(a, (m, _, k, S) => {
			this.num_ticks_since_checkpoint === 0 && (this.checkpoint = {
				cycles: this.lastEnd,
				seconds: m
			}), this.num_ticks_since_checkpoint++;
			try {
				var C = this.lastEnd;
				this.lastBegin = C;
				var y = this.checkpoint.cycles + this.num_ticks_since_checkpoint * _ * this.cps;
				if (this.lastEnd = y, this.lastTick = m, m < S) {
					console.log("skip query: too late");
					return;
				}
				const x = m + _;
				var q = !1;
				do
					if (q = !1, this.pattern.queryArc(C, y, {
						_cps: this.cps,
						cyclist: "cyclist"
					}).filter((d) => d.hasOnset() || d.context.processParts).sort((d, v) => {
						const P = d.part.begin, T = v.part.begin;
						return P.eq(T) ? d.value.cps !== void 0 ? v.value.cps !== void 0 ? 0 : -1 : v.value.cps !== void 0 ? 1 : 0 : P.sub(T);
					}).forEach((d) => {
						const v = (d.part.begin - this.checkpoint.cycles) / this.cps + this.checkpoint.seconds;
						x < v || (n?.(d, v + this.latency, d.value.cps ?? this.cps), d.value.cps !== void 0 && this.cps != d.value.cps && (q = !0, this.cps = d.value.cps, this.num_ticks_since_checkpoint = 0, this.checkpoint = {
							cycles: d.part.begin,
							seconds: v
						}));
					}), q) {
						C = y;
						const v = (x - this.checkpoint.seconds) * this.cps;
						if (y = this.checkpoint.cycles + v, this.lastEnd = y, y < C) break;
					}
				while (q);
			} catch (x) {
				Bt(x), r?.(x);
			}
		}, s, .1, .1, i, u);
	}
	now() {
		if (!this.started) return 0;
		const s = this.getTime() - this.lastTick - this.clock.duration;
		return this.lastBegin + s * this.cps;
	}
	setStarted(s) {
		this.started = s, this.onToggle?.(s);
	}
	async start() {
		if (await this.beforeStart?.(), this.checkpoint = {
			cycles: 0,
			seconds: 0
		}, this.num_ticks_since_checkpoint = 0, !this.pattern) throw new Error("Scheduler: no pattern set! call .setPattern first.");
		H("[cyclist] start"), this.clock.start(), this.setStarted(!0);
	}
	pause() {
		H("[cyclist] pause"), this.clock.pause(), this.setStarted(!1);
	}
	stop() {
		H("[cyclist] stop"), this.clock.stop(), this.lastEnd = 0, this.setStarted(!1);
	}
	async setPattern(s, n = !1) {
		this.pattern = s, n && !this.started && await this.start();
	}
	setCps(s = .5) {
		this.cps !== s && (this.cps = s, this.num_ticks_since_checkpoint = 0);
	}
	log(s, n, o) {
		const c = o.filter((r) => r.hasOnset());
		console.log(`${s.toFixed(4)} - ${n.toFixed(4)} ${Array(c.length).fill("I").join("")}`);
	}
};
var vp = class {
	constructor({ onSchedule: s, onToggle: n, getTime: o, onTrigger: c }) {
		if (c) throw new Error("onTrigger has been dropped. use onSchedule(hap, time, cps) instead, see https://codeberg.org/uzu/strudel/pulls/2138");
		this.started = !1, this.cps = .5, this.getTime = o, this.time_at_last_tick_message = 0, this.collator = new ir$1({ getTargetClockTime: o }), this.onToggle = n, this.latency = .1, this.cycle = 0, this.id = Math.round(Date.now() * Math.random()), this.worker = new SharedWorker(new URL(
			/* @vite-ignore */
			"" + new URL("data:text/javascript;base64,KGZ1bmN0aW9uKCl7InVzZSBzdHJpY3QiO2Z1bmN0aW9uIEwoKXtyZXR1cm4gcGVyZm9ybWFuY2Uubm93KCkqLjAwMX1sZXQgXz0wLHI9MCxvPS41O2NvbnN0IGg9bmV3IE1hcCxtPS4xLE09bmV3IEJyb2FkY2FzdENoYW5uZWwoInN0cnVkZWx0aWNrIiksYj0ocyxlKT0+e00ucG9zdE1lc3NhZ2Uoe3R5cGU6cyxwYXlsb2FkOmV9KX0sQz1FKEwsKHMsZSx0LG4pPT57Y29uc3QgaT1yKmUsZD1zLW4sYz1uK2QsdT1pKm8sbD1fK3UsZz1uLWMtZSxmPWUqbyxwPWwrZix5PWwrZypvO2IoInRpY2siLHtiZWdpbjpsLGVuZDpwLGNwczpvLHRpbWU6bixjeWNsZTp5fSkscisrfSxtKTtsZXQgaz0hMTtjb25zdCBJPXM9PntoLnNldChzLHtzdGFydGVkOiEwfSksIWsmJihDLnN0YXJ0KCksaz0hMCl9LEE9YXN5bmMgcz0+e2guc2V0KHMse3N0YXJ0ZWQ6ITF9KTtjb25zdCBlPUFycmF5LmZyb20oaC52YWx1ZXMoKSkuc29tZSh0PT50LnN0YXJ0ZWQpOyFrfHxlfHwoQy5zdG9wKCksdygwKSxrPSExKX0sdz1zPT57cj0wLF89c30sRD1zPT57Y29uc3R7dHlwZTplLHBheWxvYWQ6dH09cztzd2l0Y2goZSl7Y2FzZSJjcHNjaGFuZ2UiOntpZih0LmNwcyE9PW8pe2NvbnN0IG49ciptO189XytuKm8sbz10LmNwcyxyPTB9YnJlYWt9Y2FzZSJzZXRjeWNsZSI6e3codC5jeWNsZSk7YnJlYWt9Y2FzZSJ0b2dnbGUiOnt0LnN0YXJ0ZWQ/SShzLmlkKTpBKHMuaWQpO2JyZWFrfX19O3NlbGYub25jb25uZWN0PWZ1bmN0aW9uKHMpe2NvbnN0IGU9cy5wb3J0c1swXTtlLmFkZEV2ZW50TGlzdGVuZXIoIm1lc3NhZ2UiLGZ1bmN0aW9uKHQpe0QodC5kYXRhKX0pLGUuc3RhcnQoKX07ZnVuY3Rpb24gRShzLGUsdD0uMDUsbj0uMSxpPS4xKXtsZXQgZD0wLGM9MCx1PTEwKio0LGw9LjAxO2NvbnN0IGc9YT0+dD1hKHQpO2k9aXx8bi8yO2NvbnN0IGY9KCk9Pntjb25zdCBhPXMoKSxPPWErbitpO2ZvcihjPT09MCYmKGM9YStsKTtjPE87KWM9TWF0aC5yb3VuZChjKnUpL3UsYz49YSYmZShjLHQsZCxhKSxjPGEmJmNvbnNvbGUubG9nKCJUT08gTEFURSIsYyksYys9dCxkKyt9O2xldCBwO2NvbnN0IHk9KCk9PntUKCksZigpLHA9c2V0SW50ZXJ2YWwoZixuKjFlMyl9LFQ9KCk9PnAhPT12b2lkIDAmJmNsZWFySW50ZXJ2YWwocCk7cmV0dXJue3NldER1cmF0aW9uOmcsc3RhcnQ6eSxzdG9wOigpPT57ZD0wLGM9MCxUKCl9LHBhdXNlOigpPT5UKCksZHVyYXRpb246dCxpbnRlcnZhbDpuLGdldFBoYXNlOigpPT5jLG1pbkxhdGVuY3k6bH19fSkoKTsK", "" + import.meta.url).href,
			import.meta.url
		)), this.worker.port.start(), this.channel = new BroadcastChannel("strudeltick");
		const r = (l) => {
			const { cps: i, begin: u, end: w, cycle: m, time: _ } = l;
			this.cps = i, this.cycle = m;
			const k = this.collator.calculateOffset(_) + _;
			a(u, w, k), this.time_at_last_tick_message = k;
		}, a = (l, i, u) => {
			if (this.started === !1) return;
			this.pattern.queryArc(l, i, {
				_cps: this.cps,
				cyclist: "neocyclist"
			}).forEach((m) => {
				if (m.hasOnset()) {
					const k = or$1(m.whole.begin - this.cycle, this.cps) + u + this.latency;
					s?.(m, k, this.cps);
				}
			});
		};
		this.channel.onmessage = (l) => {
			if (!this.started) return;
			const { payload: i, type: u } = l.data;
			switch (u) {
				case "tick": r(i);
			}
		};
	}
	sendMessage(s, n) {
		this.worker.port.postMessage({
			type: s,
			payload: n,
			id: this.id
		});
	}
	now() {
		const s = (this.getTime() - this.time_at_last_tick_message) * this.cps;
		return this.cycle + s;
	}
	setCps(s = 1) {
		this.sendMessage("cpschange", { cps: s });
	}
	setCycle(s) {
		this.sendMessage("setcycle", { cycle: s });
	}
	setStarted(s) {
		this.sendMessage("toggle", { started: s }), this.started = s, this.onToggle?.(s);
	}
	start() {
		H("[cyclist] start"), this.setStarted(!0);
	}
	stop() {
		H("[cyclist] stop"), this.collator.reset(), this.setStarted(!1);
	}
	setPattern(s, n = !1) {
		this.pattern = s, n && !this.started && this.start();
	}
	log(s, n, o) {
		const c = o.filter((r) => r.hasOnset());
		console.log(`${s.toFixed(4)} - ${n.toFixed(4)} ${Array(c.length).fill("I").join("")}`);
	}
};
var _p = async (...e) => {
	const s = await Promise.allSettled(e), n = s.filter((o) => o.status === "fulfilled").map((o) => o.value);
	return s.forEach((o, c) => {
		o.status === "rejected" && console.warn(`evalScope: module with index ${c} could not be loaded:`, o.reason);
	}), n.forEach((o) => {
		Object.entries(o).forEach(([c, r]) => {
			globalThis[c] = r, Pe$1[c] = r;
		});
	}), n;
};
function Sp(e, s = {}) {
	const { wrapExpression: n = !0, wrapAsync: o = !0 } = s;
	n && (e = `{${e}}`), o && (e = `(async ()=>${e})()`);
	const c = `"use strict";return (${e})`;
	return Function(c)();
}
var xp = async (e, s, n) => {
	let o = {};
	if (s) {
		const a = s(e, n);
		e = a.output, o = a;
	}
	return {
		mode: "javascript",
		pattern: await Sp(e, { wrapExpression: !!s }),
		meta: o
	};
};
var J;
var mt;
var yt;
var wt;
var bt;
function Bp() {
	if (!J) throw new Error("no time set! use setTime to define a time source");
	return J();
}
function ct(e) {
	J = e;
}
var K;
function gt() {
	if (!K) throw new Error("no clockTime set! use setClockTime to define a time source");
	return K();
}
function rt(e) {
	K = e;
}
function Tp(e) {
	mt = e;
}
function Mp() {
	return mt?.();
}
function Ap(e) {
	yt = e;
}
function Fp() {
	return yt;
}
function jp(e) {
	wt = e;
}
function Lp() {
	return wt;
}
function Cp(e) {
	bt = !!e;
}
function Ip() {
	return bt;
}
function Np({ onSchedule: e, defaultOutput: s, onEvalError: n, beforeEval: o, beforeStart: c, afterEval: r, getTime: a$1, transpiler: l, onToggle: i, editPattern: u, onUpdateState: w, sync: m = !1, setInterval: _, clearInterval: k, id: S, mondo: C = !1 }) {
	if (s) throw new Error("defaultOutput has been removed. use onSchedule(hap, time, cps) instead. see https://codeberg.org/uzu/strudel/pulls/2138/");
	const y = {
		schedulerError: void 0,
		evalError: void 0,
		code: "// LOADING",
		activeCode: "// LOADING",
		pattern: void 0,
		miniLocations: [],
		widgets: [],
		pending: !1,
		started: !1
	}, q$1 = { id: S }, x = (p) => {
		Object.assign(y, p), y.isDirty = y.code !== y.activeCode, y.error = y.evalError || y.schedulerError, w?.(y);
	}, M = {
		onSchedule: Ep({ onSchedule: e }),
		getTime: a$1,
		onToggle: (p) => {
			x({ started: p }), Cp(p), i?.(p), p || ni$1();
		},
		setInterval: _,
		clearInterval: k,
		beforeStart: c
	}, d = m && typeof SharedWorker < "u" ? new vp(M) : new kp(M);
	jp(M.onSchedule), Tp(() => d.cps);
	let v = {}, P = 0, T;
	const Y = function() {
		return v = {}, P = 0, T = void 0, q;
	};
	function tt(p) {
		return p._Pattern ? p.__pure : p;
	}
	const et = async (p, h = !0) => (p = u?.(p) || p, await d.setPattern(p, h), Ap(p), p);
	ct(() => d.now()), rt(() => d.getTime());
	const kt = () => d.stop(), vt = () => d.start(), _t = () => d.pause(), St = () => d.toggle(), D = (p) => (d.setCps(tt(p)), q), st = (p) => (d.setCps(tt(p) / 60), q);
	let I = [];
	const xt = function(p) {
		return I.push(p), q;
	}, Tt = function(p) {
		return T = p, q;
	}, At = () => {
		f.prototype.p = function(h) {
			return typeof h == "string" && (h.startsWith("_") || h.endsWith("_")) ? q : (h.includes("$") && (h = `${h}${P}`, P++), v[h] = this, this);
		}, f.prototype.q = function(h) {
			return q;
		};
		try {
			for (let h = 1; h < 10; ++h) Object.defineProperty(f.prototype, `d${h}`, {
				get() {
					return this.p(h);
				},
				configurable: !0
			}), Object.defineProperty(f.prototype, `p${h}`, {
				get() {
					return this.p(h);
				},
				configurable: !0
			}), f.prototype[`q${h}`] = q;
		} catch (h) {
			console.warn("injectPatternMethods: error:", h);
		}
		const p = a("cpm", function(h, U) {
			return U._fast(h / 60 / d.cps);
		});
		return _p({
			all: xt,
			each: Tt,
			hush: Y,
			cpm: p,
			setCps: D,
			setcps: D,
			setCpm: st,
			setcpm: st
		});
	};
	return {
		scheduler: d,
		evaluate: async (p, h = !0, U = !0) => {
			if (!p) throw new Error("no code to evaluate");
			try {
				x({
					code: p,
					pending: !0
				}), await At(), ct(() => d.now()), rt(() => d.getTime()), await o?.({ code: p }), I = [], U && Y(), C && (p = `mondolang\`${p}\``);
				let { pattern: g, meta: N } = await xp(p, l, q$1);
				if (Object.keys(v).length) {
					let O = [], R = !1;
					for (const [F, jt] of Object.entries(v)) {
						const nt = F.length > 1 && F.startsWith("S");
						if (nt && R === !1 && (O = [], R = !0), !R || R && nt) {
							const Ct = jt.withState((Et) => Et.setControls({ id: F }));
							O.push(Ct);
						}
					}
					T && (O = O.map((F) => T(F))), g = A(...O);
				} else T && (g = T(g));
				if (I.length) for (const O of I) g = O(g);
				return ft$1(g) || (g = q), H("[eval] code updated"), g = await et(g, h), x({
					miniLocations: N?.miniLocations || [],
					widgets: N?.widgets || [],
					sliders: N?.sliders || [],
					activeCode: p,
					pattern: g,
					evalError: void 0,
					schedulerError: void 0,
					pending: !1
				}), r?.({
					code: p,
					pattern: g,
					meta: N
				}), g;
			} catch (g) {
				H(`[eval] error: ${g.message}`, "error"), console.error(g), x({
					evalError: g,
					pending: !1
				}), n?.(g);
			}
		},
		start: vt,
		stop: kt,
		pause: _t,
		setCps: D,
		setPattern: et,
		setCode: (p) => x({ code: p }),
		toggle: St,
		state: y
	};
}
var Ep = ({ onSchedule: e }) => async (s, n, o) => {
	try {
		(!s.context.onSchedule || !s.context.dominantSchedule) && await e(s, n, o), s.context.onSchedule && await s.context.onSchedule(s, n, o);
	} catch (c) {
		Bt(c, "getSchedule");
	}
};
var W$1;
try {
	W$1 = window?.speechSynthesis;
} catch {
	console.warn("cannot use window: not in browser?");
}
var at = W$1?.getVoices();
function $p(e, s, n) {
	W$1.cancel();
	const o = new SpeechSynthesisUtterance(e);
	o.lang = s, at = W$1.getVoices();
	const c = at.filter((r) => r.lang.includes(s));
	typeof n == "number" ? o.voice = c[n % c.length] : typeof n == "string" && (o.voice = c.find((r) => r.name === r)), speechSynthesis.speak(o);
}
var Rp = a("speak", function(e, s, n) {
	return n.onSchedule((o) => {
		$p(o.value, e, s);
	});
});
var Vp = function(e, s = {}) {
	const n = document.getElementById("code"), o = "background-image:url(" + e + ");background-size:contain;";
	n.style = o;
	const { className: c } = n, r = (i, u) => {
		({
			style: () => n.style = o + ";" + u,
			className: () => n.className = u + " " + c
		})[i]();
	}, a = Object.entries(s).filter(([i, u]) => typeof u == "function");
	Object.entries(s).filter(([i, u]) => typeof u == "string").forEach(([i, u]) => r(i, u)), a.length;
};
var Wp = () => {
	const e = document.getElementById("code");
	e && (e.style = "");
};
f.prototype.onTrigger = function(e, s = !0) {
	return console.warn("onTrigger is deprecated.. use onSchedule(hap, time, cps) instead"), this.onSchedule((n, o, c) => {
		return e(n, gt(), c, o);
	}, s);
};
f.prototype.onTriggerTime = function(e) {
	return this.onSchedule((s, n) => {
		const o = n - gt();
		setTimeout(() => {
			e(s);
		}, o * 1e3);
	}, !1);
};
// ../../node_modules/.pnpm/@strudel+mini@1.3.0/node_modules/@strudel/mini/dist/index.mjs
var dist_exports$1 = /* @__PURE__ */ __exportAll({
	StartRules: () => wr,
	SyntaxError: () => T,
	getLeafLocation: () => Ou,
	getLeafLocations: () => br,
	getLeaves: () => dr,
	h: () => kr,
	m: () => xr,
	mini: () => Nu,
	mini2ast: () => V,
	miniAllStrings: () => jr,
	minify: () => Sr,
	parse: () => _r,
	patternifyAST: () => W
});
function hr(n, A) {
	function e() {
		this.constructor = n;
	}
	e.prototype = A.prototype, n.prototype = new e();
}
function T(n, A, e, D) {
	var B = Error.call(this, n);
	return Object.setPrototypeOf && Object.setPrototypeOf(B, T.prototype), B.expected = A, B.found = e, B.location = D, B.name = "SyntaxError", B;
}
hr(T, Error);
function tu(n, A, e) {
	return e = e || " ", n.length > A ? n : (A -= n.length, e += e.repeat(A), n + e.slice(0, A));
}
T.prototype.format = function(n) {
	var A = "Error: " + this.message;
	if (this.location) {
		var e = null, D = 0;
		for (; D < n.length; D++) if (n[D].source === this.location.source) {
			e = n[D].text.split(/\r\n|\n|\r/g);
			break;
		}
		var B = this.location.start, C = this.location.source && typeof this.location.source.offset == "function" ? this.location.source.offset(B) : B, d = this.location.source + ":" + C.line + ":" + C.column;
		if (e) {
			var _ = this.location.end, g = tu("", C.line.toString().length, " "), o = e[B.line - 1], v = (B.line === _.line ? _.column : o.length + 1) - B.column || 1;
			A += `
 --> ` + d + `
` + g + ` |
` + C.line + " | " + o + `
` + g + " | " + tu("", B.column - 1, " ") + tu("", v, "^");
		} else A += `
 at ` + d;
	}
	return A;
};
T.buildMessage = function(n, A) {
	var e = {
		literal: function(o) {
			return "\"" + B(o.text) + "\"";
		},
		class: function(o) {
			var p = o.parts.map(function(v) {
				return Array.isArray(v) ? C(v[0]) + "-" + C(v[1]) : C(v);
			});
			return "[" + (o.inverted ? "^" : "") + p.join("") + "]";
		},
		any: function() {
			return "any character";
		},
		end: function() {
			return "end of input";
		},
		other: function(o) {
			return o.description;
		}
	};
	function D(o) {
		return o.charCodeAt(0).toString(16).toUpperCase();
	}
	function B(o) {
		return o.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\0/g, "\\0").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/[\x00-\x0F]/g, function(p) {
			return "\\x0" + D(p);
		}).replace(/[\x10-\x1F\x7F-\x9F]/g, function(p) {
			return "\\x" + D(p);
		});
	}
	function C(o) {
		return o.replace(/\\/g, "\\\\").replace(/\]/g, "\\]").replace(/\^/g, "\\^").replace(/-/g, "\\-").replace(/\0/g, "\\0").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/[\x00-\x0F]/g, function(p) {
			return "\\x0" + D(p);
		}).replace(/[\x10-\x1F\x7F-\x9F]/g, function(p) {
			return "\\x" + D(p);
		});
	}
	function d(o) {
		return e[o.type](o);
	}
	function _(o) {
		var p = o.map(d), v, m;
		if (p.sort(), p.length > 0) {
			for (v = 1, m = 1; v < p.length; v++) p[v - 1] !== p[v] && (p[m] = p[v], m++);
			p.length = m;
		}
		switch (p.length) {
			case 1: return p[0];
			case 2: return p[0] + " or " + p[1];
			default: return p.slice(0, -1).join(", ") + ", or " + p[p.length - 1];
		}
	}
	function g(o) {
		return o ? "\"" + B(o) + "\"" : "end of input";
	}
	return "Expected " + _(n) + " but " + g(A) + " found.";
};
function _r(n, A) {
	A = A !== void 0 ? A : {};
	var e = {}, D = A.grammarSource, B = { start: xu }, C = xu, d = ".", _ = "-", g = "0", o = ",", p = "|", v = "[", m = "]", j = "{", S = "}", Z = "%", G = "<", Tu = ">", zu = "!", Mu = "(", Wu = ")", Zu = "/", Gu = "*", Uu = "?", Xu = ":", nu = "..", Hu = "^", au = "struct", iu = "target", fu = "euclid", Au = "slow", ou = "rotL", lu = "rotR", cu = "fast", pu = "scale", Fu = "//", gu = "cat", Ju = "$", Bu = "setcps", Cu = "setbpm", Du = "hush", Ku = /^[1-9]/, Qu = /^[eE]/, Vu = /^[+\-]/, Yu = /^[0-9]/, Eu = /^[ \n\r\t\xA0]/, ue = /^["']/, ee = /^[#\--.0-9A-Z\^-_a-z~\xAA\xB5\xBA\xC0-\xD6\xD8-\xF6\xF8-\u02C1\u02C6-\u02D1\u02E0-\u02E4\u02EC\u02EE\u0370-\u0374\u0376-\u0377\u037A-\u037D\u037F\u0386\u0388-\u038A\u038C\u038E-\u03A1\u03A3-\u03F5\u03F7-\u0481\u048A-\u052F\u0531-\u0556\u0559\u0560-\u0588\u05D0-\u05EA\u05EF-\u05F2\u0620-\u064A\u066E-\u066F\u0671-\u06D3\u06D5\u06E5-\u06E6\u06EE-\u06EF\u06FA-\u06FC\u06FF\u0710\u0712-\u072F\u074D-\u07A5\u07B1\u07CA-\u07EA\u07F4-\u07F5\u07FA\u0800-\u0815\u081A\u0824\u0828\u0840-\u0858\u0860-\u086A\u08A0-\u08B4\u08B6-\u08BD\u0904-\u0939\u093D\u0950\u0958-\u0961\u0971-\u0980\u0985-\u098C\u098F-\u0990\u0993-\u09A8\u09AA-\u09B0\u09B2\u09B6-\u09B9\u09BD\u09CE\u09DC-\u09DD\u09DF-\u09E1\u09F0-\u09F1\u09FC\u0A05-\u0A0A\u0A0F-\u0A10\u0A13-\u0A28\u0A2A-\u0A30\u0A32-\u0A33\u0A35-\u0A36\u0A38-\u0A39\u0A59-\u0A5C\u0A5E\u0A72-\u0A74\u0A85-\u0A8D\u0A8F-\u0A91\u0A93-\u0AA8\u0AAA-\u0AB0\u0AB2-\u0AB3\u0AB5-\u0AB9\u0ABD\u0AD0\u0AE0-\u0AE1\u0AF9\u0B05-\u0B0C\u0B0F-\u0B10\u0B13-\u0B28\u0B2A-\u0B30\u0B32-\u0B33\u0B35-\u0B39\u0B3D\u0B5C-\u0B5D\u0B5F-\u0B61\u0B71\u0B83\u0B85-\u0B8A\u0B8E-\u0B90\u0B92-\u0B95\u0B99-\u0B9A\u0B9C\u0B9E-\u0B9F\u0BA3-\u0BA4\u0BA8-\u0BAA\u0BAE-\u0BB9\u0BD0\u0C05-\u0C0C\u0C0E-\u0C10\u0C12-\u0C28\u0C2A-\u0C39\u0C3D\u0C58-\u0C5A\u0C60-\u0C61\u0C80\u0C85-\u0C8C\u0C8E-\u0C90\u0C92-\u0CA8\u0CAA-\u0CB3\u0CB5-\u0CB9\u0CBD\u0CDE\u0CE0-\u0CE1\u0CF1-\u0CF2\u0D05-\u0D0C\u0D0E-\u0D10\u0D12-\u0D3A\u0D3D\u0D4E\u0D54-\u0D56\u0D5F-\u0D61\u0D7A-\u0D7F\u0D85-\u0D96\u0D9A-\u0DB1\u0DB3-\u0DBB\u0DBD\u0DC0-\u0DC6\u0E01-\u0E30\u0E32-\u0E33\u0E40-\u0E46\u0E81-\u0E82\u0E84\u0E87-\u0E88\u0E8A\u0E8D\u0E94-\u0E97\u0E99-\u0E9F\u0EA1-\u0EA3\u0EA5\u0EA7\u0EAA-\u0EAB\u0EAD-\u0EB0\u0EB2-\u0EB3\u0EBD\u0EC0-\u0EC4\u0EC6\u0EDC-\u0EDF\u0F00\u0F40-\u0F47\u0F49-\u0F6C\u0F88-\u0F8C\u1000-\u102A\u103F\u1050-\u1055\u105A-\u105D\u1061\u1065-\u1066\u106E-\u1070\u1075-\u1081\u108E\u10A0-\u10C5\u10C7\u10CD\u10D0-\u10FA\u10FC-\u1248\u124A-\u124D\u1250-\u1256\u1258\u125A-\u125D\u1260-\u1288\u128A-\u128D\u1290-\u12B0\u12B2-\u12B5\u12B8-\u12BE\u12C0\u12C2-\u12C5\u12C8-\u12D6\u12D8-\u1310\u1312-\u1315\u1318-\u135A\u1380-\u138F\u13A0-\u13F5\u13F8-\u13FD\u1401-\u166C\u166F-\u167F\u1681-\u169A\u16A0-\u16EA\u16EE-\u16F8\u1700-\u170C\u170E-\u1711\u1720-\u1731\u1740-\u1751\u1760-\u176C\u176E-\u1770\u1780-\u17B3\u17D7\u17DC\u1820-\u1878\u1880-\u1884\u1887-\u18A8\u18AA\u18B0-\u18F5\u1900-\u191E\u1950-\u196D\u1970-\u1974\u1980-\u19AB\u19B0-\u19C9\u1A00-\u1A16\u1A20-\u1A54\u1AA7\u1B05-\u1B33\u1B45-\u1B4B\u1B83-\u1BA0\u1BAE-\u1BAF\u1BBA-\u1BE5\u1C00-\u1C23\u1C4D-\u1C4F\u1C5A-\u1C7D\u1C80-\u1C88\u1C90-\u1CBA\u1CBD-\u1CBF\u1CE9-\u1CEC\u1CEE-\u1CF1\u1CF5-\u1CF6\u1D00-\u1DBF\u1E00-\u1F15\u1F18-\u1F1D\u1F20-\u1F45\u1F48-\u1F4D\u1F50-\u1F57\u1F59\u1F5B\u1F5D\u1F5F-\u1F7D\u1F80-\u1FB4\u1FB6-\u1FBC\u1FBE\u1FC2-\u1FC4\u1FC6-\u1FCC\u1FD0-\u1FD3\u1FD6-\u1FDB\u1FE0-\u1FEC\u1FF2-\u1FF4\u1FF6-\u1FFC\u2071\u207F\u2090-\u209C\u2102\u2107\u210A-\u2113\u2115\u2119-\u211D\u2124\u2126\u2128\u212A-\u212D\u212F-\u2139\u213C-\u213F\u2145-\u2149\u214E\u2160-\u2188\u2C00-\u2C2E\u2C30-\u2C5E\u2C60-\u2CE4\u2CEB-\u2CEE\u2CF2-\u2CF3\u2D00-\u2D25\u2D27\u2D2D\u2D30-\u2D67\u2D6F\u2D80-\u2D96\u2DA0-\u2DA6\u2DA8-\u2DAE\u2DB0-\u2DB6\u2DB8-\u2DBE\u2DC0-\u2DC6\u2DC8-\u2DCE\u2DD0-\u2DD6\u2DD8-\u2DDE\u2E2F\u3005-\u3007\u3021-\u3029\u3031-\u3035\u3038-\u303C\u3041-\u3096\u309D-\u309F\u30A1-\u30FA\u30FC-\u30FF\u3105-\u312F\u3131-\u318E\u31A0-\u31BA\u31F0-\u31FF\u3400-\u4DB5\u4E00-\u9FEF\uA000-\uA48C\uA4D0-\uA4FD\uA500-\uA60C\uA610-\uA61F\uA62A-\uA62B\uA640-\uA66E\uA67F-\uA69D\uA6A0-\uA6EF\uA717-\uA71F\uA722-\uA788\uA78B-\uA7B9\uA7F7-\uA801\uA803-\uA805\uA807-\uA80A\uA80C-\uA822\uA840-\uA873\uA882-\uA8B3\uA8F2-\uA8F7\uA8FB\uA8FD-\uA8FE\uA90A-\uA925\uA930-\uA946\uA960-\uA97C\uA984-\uA9B2\uA9CF\uA9E0-\uA9E4\uA9E6-\uA9EF\uA9FA-\uA9FE\uAA00-\uAA28\uAA40-\uAA42\uAA44-\uAA4B\uAA60-\uAA76\uAA7A\uAA7E-\uAAAF\uAAB1\uAAB5-\uAAB6\uAAB9-\uAABD\uAAC0\uAAC2\uAADB-\uAADD\uAAE0-\uAAEA\uAAF2-\uAAF4\uAB01-\uAB06\uAB09-\uAB0E\uAB11-\uAB16\uAB20-\uAB26\uAB28-\uAB2E\uAB30-\uAB5A\uAB5C-\uAB65\uAB70-\uABE2\uAC00-\uD7A3\uD7B0-\uD7C6\uD7CB-\uD7FB\uF900-\uFA6D\uFA70-\uFAD9\uFB00-\uFB06\uFB13-\uFB17\uFB1D\uFB1F-\uFB28\uFB2A-\uFB36\uFB38-\uFB3C\uFB3E\uFB40-\uFB41\uFB43-\uFB44\uFB46-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC\uFF21-\uFF3A\uFF41-\uFF5A\uFF66-\uFFBE\uFFC2-\uFFC7\uFFCA-\uFFCF\uFFD2-\uFFD7\uFFDA-\uFFDC]/, re = /^[@_]/, vu = /^[^\n]/, se = Y("number"), $u = E(".", !1), te = b([["1", "9"]], !1, !1), ne = b(["e", "E"], !1, !1), ae = b(["+", "-"], !1, !1), ie = E("-", !1), fe = E("0", !1), Ae = b([["0", "9"]], !1, !1), oe = Y("whitespace"), hu = b([
		" ",
		`
`,
		"\r",
		"	",
		"\xA0"
	], !1, !1), le = E(",", !1), ce = E("|", !1), pe = b(["\"", "'"], !1, !1), Fe = Y("a letter, a number, \"-\", \"#\", \".\", \"^\", \"_\""), ge = b([
		"#",
		["-", "."],
		["0", "9"],
		["A", "Z"],
		["^", "_"],
		["a", "z"],
		"~",
		"ª",
		"µ",
		"º",
		["À", "Ö"],
		["Ø", "ö"],
		["ø", "ˁ"],
		["ˆ", "ˑ"],
		["ˠ", "ˤ"],
		"ˬ",
		"ˮ",
		["Ͱ", "ʹ"],
		["Ͷ", "ͷ"],
		["ͺ", "ͽ"],
		"Ϳ",
		"Ά",
		["Έ", "Ί"],
		"Ό",
		["Ύ", "Ρ"],
		["Σ", "ϵ"],
		["Ϸ", "ҁ"],
		["Ҋ", "ԯ"],
		["Ա", "Ֆ"],
		"ՙ",
		["ՠ", "ֈ"],
		["א", "ת"],
		["ׯ", "ײ"],
		["ؠ", "ي"],
		["ٮ", "ٯ"],
		["ٱ", "ۓ"],
		"ە",
		["ۥ", "ۦ"],
		["ۮ", "ۯ"],
		["ۺ", "ۼ"],
		"ۿ",
		"ܐ",
		["ܒ", "ܯ"],
		["ݍ", "ޥ"],
		"ޱ",
		["ߊ", "ߪ"],
		["ߴ", "ߵ"],
		"ߺ",
		["ࠀ", "ࠕ"],
		"ࠚ",
		"ࠤ",
		"ࠨ",
		["ࡀ", "ࡘ"],
		["ࡠ", "ࡪ"],
		["ࢠ", "ࢴ"],
		["ࢶ", "ࢽ"],
		["ऄ", "ह"],
		"ऽ",
		"ॐ",
		["क़", "ॡ"],
		["ॱ", "ঀ"],
		["অ", "ঌ"],
		["এ", "ঐ"],
		["ও", "ন"],
		["প", "র"],
		"ল",
		["শ", "হ"],
		"ঽ",
		"ৎ",
		["ড়", "ঢ়"],
		["য়", "ৡ"],
		["ৰ", "ৱ"],
		"ৼ",
		["ਅ", "ਊ"],
		["ਏ", "ਐ"],
		["ਓ", "ਨ"],
		["ਪ", "ਰ"],
		["ਲ", "ਲ਼"],
		["ਵ", "ਸ਼"],
		["ਸ", "ਹ"],
		["ਖ਼", "ੜ"],
		"ਫ਼",
		["ੲ", "ੴ"],
		["અ", "ઍ"],
		["એ", "ઑ"],
		["ઓ", "ન"],
		["પ", "ર"],
		["લ", "ળ"],
		["વ", "હ"],
		"ઽ",
		"ૐ",
		["ૠ", "ૡ"],
		"ૹ",
		["ଅ", "ଌ"],
		["ଏ", "ଐ"],
		["ଓ", "ନ"],
		["ପ", "ର"],
		["ଲ", "ଳ"],
		["ଵ", "ହ"],
		"ଽ",
		["ଡ଼", "ଢ଼"],
		["ୟ", "ୡ"],
		"ୱ",
		"ஃ",
		["அ", "ஊ"],
		["எ", "ஐ"],
		["ஒ", "க"],
		["ங", "ச"],
		"ஜ",
		["ஞ", "ட"],
		["ண", "த"],
		["ந", "ப"],
		["ம", "ஹ"],
		"ௐ",
		["అ", "ఌ"],
		["ఎ", "ఐ"],
		["ఒ", "న"],
		["ప", "హ"],
		"ఽ",
		["ౘ", "ౚ"],
		["ౠ", "ౡ"],
		"ಀ",
		["ಅ", "ಌ"],
		["ಎ", "ಐ"],
		["ಒ", "ನ"],
		["ಪ", "ಳ"],
		["ವ", "ಹ"],
		"ಽ",
		"ೞ",
		["ೠ", "ೡ"],
		["ೱ", "ೲ"],
		["അ", "ഌ"],
		["എ", "ഐ"],
		["ഒ", "ഺ"],
		"ഽ",
		"ൎ",
		["ൔ", "ൖ"],
		["ൟ", "ൡ"],
		["ൺ", "ൿ"],
		["අ", "ඖ"],
		["ක", "න"],
		["ඳ", "ර"],
		"ල",
		["ව", "ෆ"],
		["ก", "ะ"],
		["า", "ำ"],
		["เ", "ๆ"],
		["ກ", "ຂ"],
		"ຄ",
		["ງ", "ຈ"],
		"ຊ",
		"ຍ",
		["ດ", "ທ"],
		["ນ", "ຟ"],
		["ມ", "ຣ"],
		"ລ",
		"ວ",
		["ສ", "ຫ"],
		["ອ", "ະ"],
		["າ", "ຳ"],
		"ຽ",
		["ເ", "ໄ"],
		"ໆ",
		["ໜ", "ໟ"],
		"ༀ",
		["ཀ", "ཇ"],
		["ཉ", "ཬ"],
		["ྈ", "ྌ"],
		["က", "ဪ"],
		"ဿ",
		["ၐ", "ၕ"],
		["ၚ", "ၝ"],
		"ၡ",
		["ၥ", "ၦ"],
		["ၮ", "ၰ"],
		["ၵ", "ႁ"],
		"ႎ",
		["Ⴀ", "Ⴥ"],
		"Ⴧ",
		"Ⴭ",
		["ა", "ჺ"],
		["ჼ", "ቈ"],
		["ቊ", "ቍ"],
		["ቐ", "ቖ"],
		"ቘ",
		["ቚ", "ቝ"],
		["በ", "ኈ"],
		["ኊ", "ኍ"],
		["ነ", "ኰ"],
		["ኲ", "ኵ"],
		["ኸ", "ኾ"],
		"ዀ",
		["ዂ", "ዅ"],
		["ወ", "ዖ"],
		["ዘ", "ጐ"],
		["ጒ", "ጕ"],
		["ጘ", "ፚ"],
		["ᎀ", "ᎏ"],
		["Ꭰ", "Ᏽ"],
		["ᏸ", "ᏽ"],
		["ᐁ", "ᙬ"],
		["ᙯ", "ᙿ"],
		["ᚁ", "ᚚ"],
		["ᚠ", "ᛪ"],
		["ᛮ", "ᛸ"],
		["ᜀ", "ᜌ"],
		["ᜎ", "ᜑ"],
		["ᜠ", "ᜱ"],
		["ᝀ", "ᝑ"],
		["ᝠ", "ᝬ"],
		["ᝮ", "ᝰ"],
		["ក", "ឳ"],
		"ៗ",
		"ៜ",
		["ᠠ", "ᡸ"],
		["ᢀ", "ᢄ"],
		["ᢇ", "ᢨ"],
		"ᢪ",
		["ᢰ", "ᣵ"],
		["ᤀ", "ᤞ"],
		["ᥐ", "ᥭ"],
		["ᥰ", "ᥴ"],
		["ᦀ", "ᦫ"],
		["ᦰ", "ᧉ"],
		["ᨀ", "ᨖ"],
		["ᨠ", "ᩔ"],
		"ᪧ",
		["ᬅ", "ᬳ"],
		["ᭅ", "ᭋ"],
		["ᮃ", "ᮠ"],
		["ᮮ", "ᮯ"],
		["ᮺ", "ᯥ"],
		["ᰀ", "ᰣ"],
		["ᱍ", "ᱏ"],
		["ᱚ", "ᱽ"],
		["ᲀ", "ᲈ"],
		["Ა", "Ჺ"],
		["Ჽ", "Ჿ"],
		["ᳩ", "ᳬ"],
		["ᳮ", "ᳱ"],
		["ᳵ", "ᳶ"],
		["ᴀ", "ᶿ"],
		["Ḁ", "ἕ"],
		["Ἐ", "Ἕ"],
		["ἠ", "ὅ"],
		["Ὀ", "Ὅ"],
		["ὐ", "ὗ"],
		"Ὑ",
		"Ὓ",
		"Ὕ",
		["Ὗ", "ώ"],
		["ᾀ", "ᾴ"],
		["ᾶ", "ᾼ"],
		"ι",
		["ῂ", "ῄ"],
		["ῆ", "ῌ"],
		["ῐ", "ΐ"],
		["ῖ", "Ί"],
		["ῠ", "Ῥ"],
		["ῲ", "ῴ"],
		["ῶ", "ῼ"],
		"ⁱ",
		"ⁿ",
		["ₐ", "ₜ"],
		"ℂ",
		"ℇ",
		["ℊ", "ℓ"],
		"ℕ",
		["ℙ", "ℝ"],
		"ℤ",
		"Ω",
		"ℨ",
		["K", "ℭ"],
		["ℯ", "ℹ"],
		["ℼ", "ℿ"],
		["ⅅ", "ⅉ"],
		"ⅎ",
		["Ⅰ", "ↈ"],
		["Ⰰ", "Ⱞ"],
		["ⰰ", "ⱞ"],
		["Ⱡ", "ⳤ"],
		["Ⳬ", "ⳮ"],
		["Ⳳ", "ⳳ"],
		["ⴀ", "ⴥ"],
		"ⴧ",
		"ⴭ",
		["ⴰ", "ⵧ"],
		"ⵯ",
		["ⶀ", "ⶖ"],
		["ⶠ", "ⶦ"],
		["ⶨ", "ⶮ"],
		["ⶰ", "ⶶ"],
		["ⶸ", "ⶾ"],
		["ⷀ", "ⷆ"],
		["ⷈ", "ⷎ"],
		["ⷐ", "ⷖ"],
		["ⷘ", "ⷞ"],
		"ⸯ",
		["々", "〇"],
		["〡", "〩"],
		["〱", "〵"],
		["〸", "〼"],
		["ぁ", "ゖ"],
		["ゝ", "ゟ"],
		["ァ", "ヺ"],
		["ー", "ヿ"],
		["ㄅ", "ㄯ"],
		["ㄱ", "ㆎ"],
		["ㆠ", "ㆺ"],
		["ㇰ", "ㇿ"],
		["㐀", "䶵"],
		["一", "鿯"],
		["ꀀ", "ꒌ"],
		["ꓐ", "ꓽ"],
		["ꔀ", "ꘌ"],
		["ꘐ", "ꘟ"],
		["ꘪ", "ꘫ"],
		["Ꙁ", "ꙮ"],
		["ꙿ", "ꚝ"],
		["ꚠ", "ꛯ"],
		["ꜗ", "ꜟ"],
		["Ꜣ", "ꞈ"],
		["Ꞌ", "ꞹ"],
		["ꟷ", "ꠁ"],
		["ꠃ", "ꠅ"],
		["ꠇ", "ꠊ"],
		["ꠌ", "ꠢ"],
		["ꡀ", "ꡳ"],
		["ꢂ", "ꢳ"],
		["ꣲ", "ꣷ"],
		"ꣻ",
		["ꣽ", "ꣾ"],
		["ꤊ", "ꤥ"],
		["ꤰ", "ꥆ"],
		["ꥠ", "ꥼ"],
		["ꦄ", "ꦲ"],
		"ꧏ",
		["ꧠ", "ꧤ"],
		["ꧦ", "ꧯ"],
		["ꧺ", "ꧾ"],
		["ꨀ", "ꨨ"],
		["ꩀ", "ꩂ"],
		["ꩄ", "ꩋ"],
		["ꩠ", "ꩶ"],
		"ꩺ",
		["ꩾ", "ꪯ"],
		"ꪱ",
		["ꪵ", "ꪶ"],
		["ꪹ", "ꪽ"],
		"ꫀ",
		"ꫂ",
		["ꫛ", "ꫝ"],
		["ꫠ", "ꫪ"],
		["ꫲ", "ꫴ"],
		["ꬁ", "ꬆ"],
		["ꬉ", "ꬎ"],
		["ꬑ", "ꬖ"],
		["ꬠ", "ꬦ"],
		["ꬨ", "ꬮ"],
		["ꬰ", "ꭚ"],
		["ꭜ", "ꭥ"],
		["ꭰ", "ꯢ"],
		["가", "힣"],
		["ힰ", "ퟆ"],
		["ퟋ", "ퟻ"],
		["豈", "舘"],
		["並", "龎"],
		["ﬀ", "ﬆ"],
		["ﬓ", "ﬗ"],
		"יִ",
		["ײַ", "ﬨ"],
		["שׁ", "זּ"],
		["טּ", "לּ"],
		"מּ",
		["נּ", "סּ"],
		["ףּ", "פּ"],
		["צּ", "ﮱ"],
		["ﯓ", "ﴽ"],
		["ﵐ", "ﶏ"],
		["ﶒ", "ﷇ"],
		["ﷰ", "ﷻ"],
		["ﹰ", "ﹴ"],
		["ﹶ", "ﻼ"],
		["Ａ", "Ｚ"],
		["ａ", "ｚ"],
		["ｦ", "ﾾ"],
		["ￂ", "ￇ"],
		["ￊ", "ￏ"],
		["ￒ", "ￗ"],
		["ￚ", "ￜ"]
	], !1, !1), _u = E("[", !1), mu = E("]", !1), Be = E("{", !1), Ce = E("}", !1), De = E("%", !1), Ee = E("<", !1), ve = E(">", !1), $e = b(["@", "_"], !1, !1), he = E("!", !1), _e = E("(", !1), me = E(")", !1), de = E("/", !1), ye = E("*", !1), we = E("?", !1), be = E(":", !1), xe = E("..", !1), ke = E("^", !1), Se = E("struct", !1), je = E("target", !1), Pe = E("euclid", !1), Re = E("slow", !1), Le = E("rotL", !1), qe = E("rotR", !1), Ie = E("fast", !1), Oe = E("scale", !1), Ne = E("//", !1), du = b([`
`], !0, !1), Te = E("cat", !1), ze = E("$", !1), Me = E("setcps", !1), We = E("setbpm", !1), Ze = E("hush", !1), Ge = function() {
		return parseFloat(k0());
	}, Ue = function(u) {
		const r = u.join("");
		return r === "." || r === "_";
	}, Xe = function(u) {
		return new Er(u.join(""));
	}, He = function(u) {
		return u;
	}, Je = function(u, r) {
		return u.arguments_.stepsPerCycle = r, u;
	}, Ke = function(u) {
		return u;
	}, Qe = function(u) {
		return u.arguments_.alignment = "polymeter_slowcat", u;
	}, Ve = function(u) {
		return (r) => r.options_.weight = (r.options_.weight ?? 1) + (u ?? 2) - 1;
	}, Ye = function(u) {
		return (r) => {
			const t = (r.options_.reps ?? 1) + (u ?? 2) - 1;
			r.options_.reps = t, r.options_.ops = r.options_.ops.filter((a) => a.type_ !== "replicate"), r.options_.ops.push({
				type_: "replicate",
				arguments_: { amount: t }
			}), r.options_.weight = t;
		};
	}, u0 = function(u, r, t) {
		return (a) => a.options_.ops.push({
			type_: "bjorklund",
			arguments_: {
				pulse: u,
				step: r,
				rotation: t
			}
		});
	}, e0 = function(u) {
		return (r) => r.options_.ops.push({
			type_: "stretch",
			arguments_: {
				amount: u,
				type: "slow"
			}
		});
	}, r0 = function(u) {
		return (r) => r.options_.ops.push({
			type_: "stretch",
			arguments_: {
				amount: u,
				type: "fast"
			}
		});
	}, s0 = function(u) {
		return (r) => r.options_.ops.push({
			type_: "degradeBy",
			arguments_: {
				amount: u,
				seed: su++
			}
		});
	}, t0 = function(u) {
		return (r) => r.options_.ops.push({
			type_: "tail",
			arguments_: { element: u }
		});
	}, n0 = function(u) {
		return (r) => r.options_.ops.push({
			type_: "range",
			arguments_: { element: u }
		});
	}, a0 = function(u, r) {
		const t = new $r(u, {
			ops: [],
			weight: 1,
			reps: 1
		});
		for (const a of r) a(t);
		return t;
	}, i0 = function(u, r) {
		return new J(r, "fastcat", void 0, !!u);
	}, f0 = function(u) {
		return {
			alignment: "stack",
			list: u
		};
	}, A0 = function(u) {
		return {
			alignment: "rand",
			list: u,
			seed: su++
		};
	}, o0 = function(u) {
		return {
			alignment: "feet",
			list: u,
			seed: su++
		};
	}, l0 = function(u, r) {
		return r && r.list.length > 0 ? new J([u, ...r.list], r.alignment, r.seed) : u;
	}, c0 = function(u, r) {
		return new J(r ? [u, ...r.list] : [u], "polymeter");
	}, p0 = function(u) {
		return u;
	}, F0 = function(u) {
		return {
			name: "struct",
			args: { mini: u }
		};
	}, g0 = function(u) {
		return {
			name: "target",
			args: { name: u }
		};
	}, B0 = function(u, r, t) {
		return {
			name: "bjorklund",
			args: {
				pulse: u,
				step: parseInt(r)
			}
		};
	}, C0 = function(u) {
		return {
			name: "stretch",
			args: { amount: u }
		};
	}, D0 = function(u) {
		return {
			name: "shift",
			args: { amount: "-" + u }
		};
	}, E0 = function(u) {
		return {
			name: "shift",
			args: { amount: u }
		};
	}, v0 = function(u) {
		return {
			name: "stretch",
			args: { amount: "1/" + u }
		};
	}, $0 = function(u) {
		return {
			name: "scale",
			args: { scale: u.join("") }
		};
	}, yu = function(u, r) {
		return r;
	}, h0 = function(u, r) {
		return r.unshift(u), new J(r, "slowcat");
	}, _0 = function(u) {
		return u;
	}, m0 = function(u, r) {
		return new vr(u.name, u.args, r);
	}, d0 = function(u) {
		return u;
	}, y0 = function(u) {
		return u;
	}, w0 = function(u) {
		return new ru("setcps", { value: u });
	}, b0 = function(u) {
		return new ru("setcps", { value: u / 120 / 2 });
	}, x0 = function() {
		return new ru("hush");
	}, s = A.peg$currPos | 0, F = s, P = [{
		line: 1,
		column: 1
	}], y = s, U = A.peg$maxFailExpected || [], i = A.peg$silentFails | 0, z;
	if (A.startRule) {
		if (!(A.startRule in B)) throw new Error(`Can't start parsing from rule "` + A.startRule + "\".");
		C = B[A.startRule];
	}
	function k0() {
		return n.substring(F, s);
	}
	function wu() {
		return uu(F, s);
	}
	function E(u, r) {
		return {
			type: "literal",
			text: u,
			ignoreCase: r
		};
	}
	function b(u, r, t) {
		return {
			type: "class",
			parts: u,
			inverted: r,
			ignoreCase: t
		};
	}
	function S0() {
		return { type: "end" };
	}
	function Y(u) {
		return {
			type: "other",
			description: u
		};
	}
	function bu(u) {
		var r = P[u], t;
		if (r) return r;
		if (u >= P.length) t = P.length - 1;
		else for (t = u; !P[--t];);
		for (r = P[t], r = {
			line: r.line,
			column: r.column
		}; t < u;) n.charCodeAt(t) === 10 ? (r.line++, r.column = 1) : r.column++, t++;
		return P[u] = r, r;
	}
	function uu(u, r, t) {
		var a = bu(u), f = bu(r);
		return {
			source: D,
			start: {
				offset: u,
				line: a.line,
				column: a.column
			},
			end: {
				offset: r,
				line: f.line,
				column: f.column
			}
		};
	}
	function l(u) {
		s < y || (s > y && (y = s, U = []), U.push(u));
	}
	function j0(u, r, t) {
		return new T(T.buildMessage(u, r), u, r, t);
	}
	function xu() {
		return Dr();
	}
	function x() {
		var u, r;
		return i++, u = s, O0(), r = X(), r !== e ? (I0(), q0(), F = u, u = Ge()) : (s = u, u = e), i--, u === e && i === 0 && l(se), u;
	}
	function P0() {
		var u;
		return n.charCodeAt(s) === 46 ? (u = d, s++) : (u = e, i === 0 && l($u)), u;
	}
	function R0() {
		var u = n.charAt(s);
		return Ku.test(u) ? s++ : (u = e, i === 0 && l(te)), u;
	}
	function L0() {
		var u = n.charAt(s);
		return Qu.test(u) ? s++ : (u = e, i === 0 && l(ne)), u;
	}
	function q0() {
		var u = s, r = L0(), t, a, f;
		if (r !== e) {
			if (t = n.charAt(s), Vu.test(t) ? s++ : (t = e, i === 0 && l(ae)), t === e && (t = null), a = [], f = R(), f !== e) for (; f !== e;) a.push(f), f = R();
			else a = e;
			a !== e ? (r = [
				r,
				t,
				a
			], u = r) : (s = u, u = e);
		} else s = u, u = e;
		return u;
	}
	function I0() {
		var u = s, r = P0(), t, a;
		if (r !== e) {
			if (t = [], a = R(), a !== e) for (; a !== e;) t.push(a), a = R();
			else t = e;
			t !== e ? (r = [r, t], u = r) : (s = u, u = e);
		} else s = u, u = e;
		return u;
	}
	function X() {
		var u = N0(), r, t, a;
		if (u === e) if (u = s, r = R0(), r !== e) {
			for (t = [], a = R(); a !== e;) t.push(a), a = R();
			r = [r, t], u = r;
		} else s = u, u = e;
		return u;
	}
	function O0() {
		var u;
		return n.charCodeAt(s) === 45 ? (u = _, s++) : (u = e, i === 0 && l(ie)), u;
	}
	function N0() {
		var u;
		return n.charCodeAt(s) === 48 ? (u = g, s++) : (u = e, i === 0 && l(fe)), u;
	}
	function R() {
		var u = n.charAt(s);
		return Yu.test(u) ? s++ : (u = e, i === 0 && l(Ae)), u;
	}
	function c() {
		var u, r;
		for (i++, u = [], r = n.charAt(s), Eu.test(r) ? s++ : (r = e, i === 0 && l(hu)); r !== e;) u.push(r), r = n.charAt(s), Eu.test(r) ? s++ : (r = e, i === 0 && l(hu));
		return i--, r = e, i === 0 && l(oe), u;
	}
	function L() {
		var u = s, r = c(), t, a;
		return n.charCodeAt(s) === 44 ? (t = o, s++) : (t = e, i === 0 && l(le)), t !== e ? (a = c(), r = [
			r,
			t,
			a
		], u = r) : (s = u, u = e), u;
	}
	function ku() {
		var u = s, r = c(), t, a;
		return n.charCodeAt(s) === 124 ? (t = p, s++) : (t = e, i === 0 && l(ce)), t !== e ? (a = c(), r = [
			r,
			t,
			a
		], u = r) : (s = u, u = e), u;
	}
	function Su() {
		var u = s, r = c(), t, a;
		return n.charCodeAt(s) === 46 ? (t = d, s++) : (t = e, i === 0 && l($u)), t !== e ? (a = c(), r = [
			r,
			t,
			a
		], u = r) : (s = u, u = e), u;
	}
	function q() {
		var u = n.charAt(s);
		return ue.test(u) ? s++ : (u = e, i === 0 && l(pe)), u;
	}
	function H() {
		var u;
		return i++, u = n.charAt(s), ee.test(u) ? s++ : (u = e, i === 0 && l(ge)), i--, u === e && i === 0 && l(Fe), u;
	}
	function ju() {
		var u = s, r, t, a;
		if (c(), r = [], t = H(), t !== e) for (; t !== e;) r.push(t), t = H();
		else r = e;
		return r !== e ? (t = c(), F = s, a = Ue(r), a ? a = e : a = void 0, a !== e ? (F = u, u = Xe(r)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function T0() {
		var u = s, r, t, a;
		return c(), n.charCodeAt(s) === 91 ? (r = v, s++) : (r = e, i === 0 && l(_u)), r !== e ? (c(), t = Lu(), t !== e ? (c(), n.charCodeAt(s) === 93 ? (a = m, s++) : (a = e, i === 0 && l(mu)), a !== e ? (c(), F = u, u = He(t)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function z0() {
		var u = s, r, t, a, f;
		return c(), n.charCodeAt(s) === 123 ? (r = j, s++) : (r = e, i === 0 && l(Be)), r !== e ? (c(), t = qu(), t !== e ? (c(), n.charCodeAt(s) === 125 ? (a = S, s++) : (a = e, i === 0 && l(Ce)), a !== e ? (f = M0(), f === e && (f = null), c(), F = u, u = Je(t, f)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function M0() {
		var u = s, r, t;
		return n.charCodeAt(s) === 37 ? (r = Z, s++) : (r = e, i === 0 && l(De)), r !== e ? (t = I(), t !== e ? (F = u, u = Ke(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function W0() {
		var u = s, r, t, a;
		return c(), n.charCodeAt(s) === 60 ? (r = G, s++) : (r = e, i === 0 && l(Ee)), r !== e ? (c(), t = qu(), t !== e ? (c(), n.charCodeAt(s) === 62 ? (a = Tu, s++) : (a = e, i === 0 && l(ve)), a !== e ? (c(), F = u, u = Qe(t)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function I() {
		var u = ju();
		return u === e && (u = T0(), u === e && (u = z0(), u === e && (u = W0()))), u;
	}
	function Pu() {
		var u = Z0();
		return u === e && (u = U0(), u === e && (u = X0(), u === e && (u = H0(), u === e && (u = G0(), u === e && (u = J0(), u === e && (u = K0(), u === e && (u = Q0()))))))), u;
	}
	function Z0() {
		var u = s, r, t;
		return c(), r = n.charAt(s), re.test(r) ? s++ : (r = e, i === 0 && l($e)), r !== e ? (t = x(), t === e && (t = null), F = u, u = Ve(t)) : (s = u, u = e), u;
	}
	function G0() {
		var u = s, r, t;
		return c(), n.charCodeAt(s) === 33 ? (r = zu, s++) : (r = e, i === 0 && l(he)), r !== e ? (t = x(), t === e && (t = null), F = u, u = Ye(t)) : (s = u, u = e), u;
	}
	function U0() {
		var u = s, r, t, a, f, h, w;
		return n.charCodeAt(s) === 40 ? (r = Mu, s++) : (r = e, i === 0 && l(_e)), r !== e ? (c(), t = M(), t !== e ? (c(), a = L(), a !== e ? (c(), f = M(), f !== e ? (c(), L(), c(), h = M(), h === e && (h = null), c(), n.charCodeAt(s) === 41 ? (w = Wu, s++) : (w = e, i === 0 && l(me)), w !== e ? (F = u, u = u0(t, f, h)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function X0() {
		var u = s, r, t;
		return n.charCodeAt(s) === 47 ? (r = Zu, s++) : (r = e, i === 0 && l(de)), r !== e ? (t = I(), t !== e ? (F = u, u = e0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function H0() {
		var u = s, r, t;
		return n.charCodeAt(s) === 42 ? (r = Gu, s++) : (r = e, i === 0 && l(ye)), r !== e ? (t = I(), t !== e ? (F = u, u = r0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function J0() {
		var u = s, r, t;
		return n.charCodeAt(s) === 63 ? (r = Uu, s++) : (r = e, i === 0 && l(we)), r !== e ? (t = x(), t === e && (t = null), F = u, u = s0(t)) : (s = u, u = e), u;
	}
	function K0() {
		var u = s, r, t;
		return n.charCodeAt(s) === 58 ? (r = Xu, s++) : (r = e, i === 0 && l(be)), r !== e ? (t = I(), t !== e ? (F = u, u = t0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function Q0() {
		var u = s, r, t;
		return n.substr(s, 2) === nu ? (r = nu, s += 2) : (r = e, i === 0 && l(xe)), r !== e ? (t = I(), t !== e ? (F = u, u = n0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function M() {
		var u = s, r = I(), t, a;
		if (r !== e) {
			for (t = [], a = Pu(); a !== e;) t.push(a), a = Pu();
			F = u, u = a0(r, t);
		} else s = u, u = e;
		return u;
	}
	function k() {
		var u = s, r, t, a;
		if (n.charCodeAt(s) === 94 ? (r = Hu, s++) : (r = e, i === 0 && l(ke)), r === e && (r = null), t = [], a = M(), a !== e) for (; a !== e;) t.push(a), a = M();
		else t = e;
		return t !== e ? (F = u, u = i0(r, t)) : (s = u, u = e), u;
	}
	function Ru() {
		var u = s, r = [], t = s, a = L(), f;
		if (a !== e ? (f = k(), f !== e ? t = f : (s = t, t = e)) : (s = t, t = e), t !== e) for (; t !== e;) r.push(t), t = s, a = L(), a !== e ? (f = k(), f !== e ? t = f : (s = t, t = e)) : (s = t, t = e);
		else r = e;
		return r !== e && (F = u, r = f0(r)), u = r, u;
	}
	function V0() {
		var u = s, r = [], t = s, a = ku(), f;
		if (a !== e ? (f = k(), f !== e ? t = f : (s = t, t = e)) : (s = t, t = e), t !== e) for (; t !== e;) r.push(t), t = s, a = ku(), a !== e ? (f = k(), f !== e ? t = f : (s = t, t = e)) : (s = t, t = e);
		else r = e;
		return r !== e && (F = u, r = A0(r)), u = r, u;
	}
	function Y0() {
		var u = s, r = [], t = s, a = Su(), f;
		if (a !== e ? (f = k(), f !== e ? t = f : (s = t, t = e)) : (s = t, t = e), t !== e) for (; t !== e;) r.push(t), t = s, a = Su(), a !== e ? (f = k(), f !== e ? t = f : (s = t, t = e)) : (s = t, t = e);
		else r = e;
		return r !== e && (F = u, r = o0(r)), u = r, u;
	}
	function Lu() {
		var u = s, r = k(), t;
		return r !== e ? (t = Ru(), t === e && (t = V0(), t === e && (t = Y0())), t === e && (t = null), F = u, u = l0(r, t)) : (s = u, u = e), u;
	}
	function qu() {
		var u = s, r = k(), t;
		return r !== e ? (t = Ru(), t === e && (t = null), F = u, u = c0(r, t)) : (s = u, u = e), u;
	}
	function ur() {
		var u = s, r, t, a;
		return c(), r = q(), r !== e ? (c(), t = Lu(), t !== e ? (c(), a = q(), a !== e ? (F = u, u = p0(t)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function er() {
		var u = Ar();
		return u === e && (u = nr(), u === e && (u = fr(), u === e && (u = sr(), u === e && (u = tr(), u === e && (u = rr(), u === e && (u = ir(), u === e && (u = ar()))))))), u;
	}
	function rr() {
		var u = s, r, t;
		return n.substr(s, 6) === au ? (r = au, s += 6) : (r = e, i === 0 && l(Se)), r !== e ? (c(), t = O(), t !== e ? (F = u, u = F0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function sr() {
		var u = s, r, t, a, f;
		return n.substr(s, 6) === iu ? (r = iu, s += 6) : (r = e, i === 0 && l(je)), r !== e ? (c(), t = q(), t !== e ? (a = ju(), a !== e ? (f = q(), f !== e ? (F = u, u = g0(a)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function tr() {
		var u = s, r, t, a;
		return n.substr(s, 6) === fu ? (r = fu, s += 6) : (r = e, i === 0 && l(Pe)), r !== e ? (c(), t = X(), t !== e ? (c(), a = X(), a !== e ? (c(), X(), F = u, u = B0(t, a)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function nr() {
		var u = s, r, t;
		return n.substr(s, 4) === Au ? (r = Au, s += 4) : (r = e, i === 0 && l(Re)), r !== e ? (c(), t = x(), t !== e ? (F = u, u = C0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function ar() {
		var u = s, r, t;
		return n.substr(s, 4) === ou ? (r = ou, s += 4) : (r = e, i === 0 && l(Le)), r !== e ? (c(), t = x(), t !== e ? (F = u, u = D0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function ir() {
		var u = s, r, t;
		return n.substr(s, 4) === lu ? (r = lu, s += 4) : (r = e, i === 0 && l(qe)), r !== e ? (c(), t = x(), t !== e ? (F = u, u = E0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function fr() {
		var u = s, r, t;
		return n.substr(s, 4) === cu ? (r = cu, s += 4) : (r = e, i === 0 && l(Ie)), r !== e ? (c(), t = x(), t !== e ? (F = u, u = v0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function Ar() {
		var u = s, r, t, a, f;
		if (n.substr(s, 5) === pu ? (r = pu, s += 5) : (r = e, i === 0 && l(Oe)), r !== e) if (c(), t = q(), t !== e) {
			if (a = [], f = H(), f !== e) for (; f !== e;) a.push(f), f = H();
			else a = e;
			a !== e ? (f = q(), f !== e ? (F = u, u = $0(a)) : (s = u, u = e)) : (s = u, u = e);
		} else s = u, u = e;
		else s = u, u = e;
		return u;
	}
	function eu() {
		var u = s, r, t, a;
		if (n.substr(s, 2) === Fu ? (r = Fu, s += 2) : (r = e, i === 0 && l(Ne)), r !== e) {
			for (t = [], a = n.charAt(s), vu.test(a) ? s++ : (a = e, i === 0 && l(du)); a !== e;) t.push(a), a = n.charAt(s), vu.test(a) ? s++ : (a = e, i === 0 && l(du));
			r = [r, t], u = r;
		} else s = u, u = e;
		return u;
	}
	function or() {
		var u = s, r, t, a, f, h, w, N;
		if (n.substr(s, 3) === gu ? (r = gu, s += 3) : (r = e, i === 0 && l(Te)), r !== e) if (c(), n.charCodeAt(s) === 91 ? (t = v, s++) : (t = e, i === 0 && l(_u)), t !== e) if (c(), a = O(), a !== e) {
			for (f = [], h = s, w = L(), w !== e ? (N = O(), N !== e ? (F = h, h = yu(a, N)) : (s = h, h = e)) : (s = h, h = e); h !== e;) f.push(h), h = s, w = L(), w !== e ? (N = O(), N !== e ? (F = h, h = yu(a, N)) : (s = h, h = e)) : (s = h, h = e);
			h = c(), n.charCodeAt(s) === 93 ? (w = m, s++) : (w = e, i === 0 && l(mu)), w !== e ? (F = u, u = h0(a, f)) : (s = u, u = e);
		} else s = u, u = e;
		else s = u, u = e;
		else s = u, u = e;
		return u;
	}
	function lr() {
		var u = or();
		return u === e && (u = ur()), u;
	}
	function O() {
		var u = s, r = lr(), t, a, f;
		if (r !== e) {
			for (c(), t = [], a = eu(); a !== e;) t.push(a), a = eu();
			F = u, u = _0(r);
		} else s = u, u = e;
		return u === e && (u = s, r = er(), r !== e ? (c(), n.charCodeAt(s) === 36 ? (t = Ju, s++) : (t = e, i === 0 && l(ze)), t !== e ? (a = c(), f = O(), f !== e ? (F = u, u = m0(r, f)) : (s = u, u = e)) : (s = u, u = e)) : (s = u, u = e)), u;
	}
	function cr() {
		var u = s, r = O();
		return r !== e && (F = u, r = d0(r)), u = r, u === e && (u = eu()), u;
	}
	function pr() {
		return cr();
	}
	function Fr() {
		var u = s, r;
		return c(), r = gr(), r === e && (r = Br(), r === e && (r = Cr())), r !== e ? (c(), F = u, u = y0(r)) : (s = u, u = e), u;
	}
	function gr() {
		var u = s, r, t;
		return n.substr(s, 6) === Bu ? (r = Bu, s += 6) : (r = e, i === 0 && l(Me)), r !== e ? (c(), t = x(), t !== e ? (F = u, u = w0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function Br() {
		var u = s, r, t;
		return n.substr(s, 6) === Cu ? (r = Cu, s += 6) : (r = e, i === 0 && l(We)), r !== e ? (c(), t = x(), t !== e ? (F = u, u = b0(t)) : (s = u, u = e)) : (s = u, u = e), u;
	}
	function Cr() {
		var u = s, r;
		return n.substr(s, 4) === Du ? (r = Du, s += 4) : (r = e, i === 0 && l(Ze)), r !== e && (F = u, r = x0()), u = r, u;
	}
	function Dr() {
		var u = pr();
		return u === e && (u = Fr()), u;
	}
	var Er = function(u) {
		this.type_ = "atom", this.source_ = u, this.location_ = wu();
	}, J = function(u, r, t, a) {
		this.type_ = "pattern", this.arguments_ = {
			alignment: r,
			_steps: a
		}, t !== void 0 && (this.arguments_.seed = t), this.source_ = u;
	}, vr = function(u, r, t) {
		this.type_ = u, this.arguments_ = r, this.source_ = t;
	}, $r = function(u, r) {
		this.type_ = "element", this.source_ = u, this.options_ = r, this.location_ = wu();
	}, ru = function(u, r) {
		this.type_ = "command", this.name_ = u, this.options_ = r;
	}, su = 0;
	if (z = C(), A.peg$library) return (
	/** @type {any} */
	{
		peg$result: z,
		peg$currPos: s,
		peg$FAILED: e,
		peg$maxFailExpected: U,
		peg$maxFailPos: y
	});
	if (z !== e && s === n.length) return z;
	throw z !== e && s < n.length && l(S0()), j0(U, y < n.length ? n.charAt(y) : null, y < n.length ? uu(y, y + 1) : uu(y, y));
}
var wr = ["start"];
var Iu = 3e-4;
var mr = (n, A) => (e, D) => {
	const d = n.source_[D].options_?.ops, _ = e.__steps_source;
	if (d) for (const g of d) switch (g.type_) {
		case "stretch": {
			const o = ["fast", "slow"], { type: p$1, amount: v } = g.arguments_;
			if (!o.includes(p$1)) throw new Error(`mini: stretch: type must be one of ${o.join("|")} but got ${p$1}`);
			e = p(e)[p$1](A(v));
			break;
		}
		case "replicate": {
			const { amount: o } = g.arguments_;
			e = p(e), e = e._repeatCycles(o)._fast(o);
			break;
		}
		case "bjorklund":
			g.arguments_.rotation ? e = e.euclidRot(A(g.arguments_.pulse), A(g.arguments_.step), A(g.arguments_.rotation)) : e = e.euclid(A(g.arguments_.pulse), A(g.arguments_.step));
			break;
		case "degradeBy":
			e = p(e)._degradeByWith(T$1.early(Iu * g.arguments_.seed), g.arguments_.amount ?? .5);
			break;
		case "tail": {
			const o = A(g.arguments_.element);
			e = e.fmap((p) => (v) => Array.isArray(p) ? [...p, v] : [p, v]).appLeft(o);
			break;
		}
		case "range": {
			const o = A(g.arguments_.element);
			e = p(e);
			const p$2 = (m, j, S = 1) => Array.from({ length: Math.abs(j - m) / S + 1 }, (Z, G) => m < j ? m + G * S : m - G * S);
			e = ((m, j) => m.squeezeBind((S) => j.bind((Z) => O(...p$2(S, Z)))))(e, o);
			break;
		}
		default: console.warn(`operator "${g.type_}" not implemented`);
	}
	return e.__steps_source = e.__steps_source || _, e;
};
function W(n, A$1, e, D = 0) {
	e?.(n);
	const B = (C) => W(C, A$1, e, D);
	switch (n.type_) {
		case "pattern": {
			const C = n.source_.map((o) => B(o)).map(mr(n, B)), d = n.arguments_.alignment, _ = C.filter((o) => o.__steps_source);
			let g;
			switch (d) {
				case "stack":
					g = A(...C), _.length && (g._steps = F(..._.map((o) => h(o._steps))));
					break;
				case "polymeter_slowcat":
					g = A(...C.map((o) => o._slow(o.__weight))), _.length && (g._steps = F(..._.map((o) => h(o._steps))));
					break;
				case "polymeter": {
					const o = n.arguments_.stepsPerCycle ? B(n.arguments_.stepsPerCycle).fmap((v) => h(v)) : S(h(C.length > 0 ? C[0].__weight : 1));
					g = A(...C.map((v) => v.fast(o.fmap((m) => m.div(v.__weight)))));
					break;
				}
				case "rand":
					g = te$1(T$1.early(Iu * n.arguments_.seed).segment(1), C), _.length && (g._steps = F(..._.map((o) => h(o._steps))));
					break;
				case "feet":
					g = O(...C);
					break;
				default:
					if (n.source_.some((p) => !!p.options_?.weight)) {
						const p = n.source_.reduce((v, m) => v.add(m.options_?.weight || h(1)), h(0));
						g = an$1(...n.source_.map((v, m) => [v.options_?.weight || h(1), C[m]])), g.__weight = p, g._steps = p, _.length && (g._steps = g._steps.mul(F(..._.map((v) => h(v._steps)))));
					} else g = P(...C), g._steps = C.length;
					n.arguments_._steps && (g.__steps_source = !0);
			}
			return _.length && (g.__steps_source = !0), g;
		}
		case "element": return B(n.source_);
		case "atom": {
			if (n.source_ === "~" || n.source_ === "-") return q;
			if (!n.location_) return console.warn("no location for", n), n.source_;
			const C = isNaN(Number(n.source_)) ? n.source_ : Number(n.source_);
			if (D === -1) return S(C);
			const [d, _] = Ou(A$1, n, D);
			return S(C).withLoc(d, _);
		}
		case "stretch": return B(n.source_).slow(B(n.arguments_.amount));
		default: return console.warn(`node type "${n.type_}" not implemented -> returning silence`), q;
	}
}
var Ou = (n, A, e = 0) => {
	const { start: D, end: B } = A.location_, C = n?.split("").slice(D.offset, B.offset).join(""), [d = 0, _ = 0] = C ? C.split(A.source_).map((g) => g.split("").filter((o) => o === " ").length) : [];
	return [D.offset + d + e, B.offset - _ + e];
};
var V = (n, A = 0, e = n) => {
	try {
		return _r(n);
	} catch (D) {
		const B = [D.location.start.offset + A, D.location.end.offset + A], C = e.slice(0, B[0]).split(`
`).length;
		throw new Error(`[mini] parse error at line ${C}: ${D.message}`);
	}
};
var dr = (n, A, e) => {
	const D = V(n, A, e);
	let B = [];
	return W(D, n, (C) => {
		C.type_ === "atom" && B.push(C);
	}, -1), B;
};
var br = (n, A = 0, e) => dr(n, A, e).map((D) => Ou(n, D, A));
var Nu = (...n) => {
	return P(...n.map((e) => {
		const D = `"${e}"`;
		return W(V(D), D);
	}));
};
var xr = (n, A) => {
	const e = `"${n}"`;
	return W(V(e), e, null, A);
};
var kr = (n) => {
	return W(V(n), n);
};
function Sr(n) {
	return typeof n == "string" ? Nu(n) : p(n);
}
function jr() {
	ar$1(Nu);
}
// src/pattern/strudel-bridge.ts
/**
* Strudel setup. Strudel (AGPL-3.0-or-later) is used directly; this module
* only enables mini-notation for plain strings and exposes the modules for
* project-file evaluation.
*/
var ready = false;
/** Enables mini-notation for all strings (`s("bd*4")`). Idempotent. */
function initStrudel() {
	if (ready) return;
	jr();
	ready = true;
}
/** Host modules for evaluating pattern files (`import { s } from '@strudel/core'`). */
function strudelModules() {
	initStrudel();
	return {
		"@strudel/core": dist_exports,
		"@strudel/mini": dist_exports$1
	};
}
/** Strudel's Pattern class. */
var StrudelPatternClass = f;
// src/pattern/define-pattern.ts
var DEFAULT_TEMPO = 120;
var PatternImpl = class {
	__patternDefinition;
	constructor(__patternDefinition) {
		this.__patternDefinition = __patternDefinition;
	}
};
function isStrudelPattern(value) {
	return value instanceof StrudelPatternClass;
}
function isTrommelPattern(value) {
	return value instanceof PatternImpl;
}
/** Defines a pattern: a Strudel pattern plus tempo, mixer and timing feel. */
function definePattern(def) {
	if (!isStrudelPattern(def.pattern)) throw new VoiceDefinitionError("expected a Strudel pattern (e.g. stack(s(\"bd*4\")))", "pattern");
	const out = {
		pattern: def.pattern,
		tempo: checkRange("tempo", def.tempo ?? 120, 1, 999)
	};
	if (def.mixer) out.mixer = def.mixer;
	if (def.swing !== void 0) out.swing = checkRange("swing", def.swing, 0, 1);
	if (def.humanize !== void 0) out.humanize = checkRange("humanize", def.humanize, 0, 50);
	return new PatternImpl(out);
}
/**
* Normalizes a pattern module's default export: `definePattern(...)` or a
* bare Strudel pattern (`export default stack(...)`).
*/
function patternDefinitionOf(value) {
	if (isTrommelPattern(value)) return value.__patternDefinition;
	if (isStrudelPattern(value)) return {
		pattern: value,
		tempo: 120
	};
}
// src/pattern/notes.ts
var BASE = {
	c: 0,
	d: 2,
	e: 4,
	f: 5,
	g: 7,
	a: 9,
	b: 11
};
var NOTE_RE = /^([a-gA-G])((?:#|b|s)*)(-?\d+)?$/;
/** MIDI number of a note name (`'C4'`, `'f#2'`, `'eb3'`) or number. Octave defaults to 3 (Strudel). */
function noteToMidi(note) {
	if (typeof note === "number") return Number.isFinite(note) ? note : void 0;
	const m = NOTE_RE.exec(note.trim());
	if (!m) return void 0;
	const base = BASE[(m[1] ?? "").toLowerCase()];
	if (base === void 0) return void 0;
	let accidental = 0;
	for (const c of m[2] ?? "") accidental += c === "b" ? -1 : 1;
	return ((m[3] === void 0 ? 3 : Number(m[3])) + 1) * 12 + base + accidental;
}
var NAMES = [
	"C",
	"C#",
	"D",
	"D#",
	"E",
	"F",
	"F#",
	"G",
	"G#",
	"A",
	"A#",
	"B"
];
function midiToNote(midi) {
	return `${NAMES[(midi % 12 + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}
// src/pattern/voice-output.ts
/** Strudel's standard drum aliases. */
var STRUDEL_ALIASES = {
	bd: "kick",
	sd: "snare",
	hh: "hihat",
	oh: "openhat",
	cp: "clap",
	rim: "rimshot",
	lt: "lowtom",
	mt: "midtom",
	ht: "hitom",
	cr: "crash",
	rd: "ride",
	cb: "cowbell"
};
function voicePool(voices) {
	const pool = /* @__PURE__ */ new Map();
	for (const [id, def] of Object.entries(voices)) pool.set(id, {
		rootMidi: noteToMidi(def.source.rootNote) ?? 60,
		externalParams: def.externalParams ?? []
	});
	return pool;
}
/** Resolves a Strudel sound name to a voice id (direct name, then alias). */
function resolveVoice(sound, pool) {
	if (pool.has(sound)) return sound;
	const alias = STRUDEL_ALIASES[sound];
	return alias !== void 0 && pool.has(alias) ? alias : void 0;
}
var isNumber = (v) => typeof v === "number" && Number.isFinite(v);
/**
* Maps a hap value (`{ s, gain, pan, note, ... }`) to a trigger:
* `gain` × `velocity` → velocity, Strudel `pan` (0..1) → -1..1,
* `note` → pitch relative to the voice's root note, declared external
* params pass through. Returns `undefined` for unknown sounds.
*/
function hapToTrigger(value, pool) {
	if (typeof value !== "object" || value === null) return void 0;
	const v = value;
	const sound = typeof v.s === "string" ? v.s : typeof v.sound === "string" ? v.sound : void 0;
	if (sound === void 0) return void 0;
	const voice = resolveVoice(sound, pool);
	const info = voice === void 0 ? void 0 : pool.get(voice);
	if (voice === void 0 || !info) return void 0;
	const params = {};
	const gain = isNumber(v.gain) ? v.gain : 1;
	const velocity = isNumber(v.velocity) ? v.velocity : 1;
	if (gain !== 1 || velocity !== 1) params.velocity = gain * velocity;
	if (isNumber(v.pan)) params.pan = v.pan * 2 - 1;
	if (v.note !== void 0) {
		const midi = noteToMidi(v.note);
		if (midi !== void 0) params.pitch = midi - info.rootMidi;
	}
	for (const name of info.externalParams) {
		const p = v[name];
		if (typeof p === "number" || typeof p === "string" || typeof p === "boolean") params[name] = p;
	}
	return {
		voice,
		params
	};
}
// src/pattern/events.ts
/** Cycles per second: one cycle is a 4/4 bar. */
function cyclesPerSecond(tempo) {
	return tempo / 240;
}
/** Deterministic pseudo-random value in [-1, 1) from a number. */
function hashUnit(x) {
	let h = Math.floor(x * 1e6) | 0;
	h = Math.imul(h ^ h >>> 16, 73244475);
	h = Math.imul(h ^ h >>> 16, 73244475);
	h ^= h >>> 16;
	return (h >>> 0) / 4294967296 * 2 - 1;
}
/** Applies swing (off-beat 16ths) and humanize to an onset in cycles. */
function feel(cycle, swing, humanizeCycles) {
	let t = cycle;
	if (swing > 0) {
		const sixteenth = 1 / 16;
		const pos = cycle / sixteenth;
		const index = Math.round(pos);
		if (Math.abs(pos - index) < 1e-9 && index % 2 === 1) t += swing * (sixteenth / 3);
	}
	if (humanizeCycles > 0) t += hashUnit(cycle) * humanizeCycles;
	return t;
}
/**
* Evaluates `[fromCycle, toCycle)` of a pattern into voice triggers. Times
* are seconds from cycle 0. Haps whose sound has no voice are skipped.
*/
function queryEvents(def, fromCycle, toCycle, pool, unknownSounds) {
	initStrudel();
	const cps = cyclesPerSecond(def.tempo ?? 120);
	const swing = def.swing ?? 0;
	const humanize = (def.humanize ?? 0) / 1e3 * cps;
	const pattern = def.pattern;
	const events = [];
	for (const hap of pattern.queryArc(fromCycle, toCycle)) {
		if (!hap.hasOnset() || !hap.whole) continue;
		const trigger = hapToTrigger(hap.value, pool);
		if (!trigger) {
			const v = hap.value;
			if (unknownSounds && typeof v?.s === "string") unknownSounds.add(v.s);
			continue;
		}
		const begin = hap.whole.begin.valueOf();
		const end = hap.whole.end.valueOf();
		events.push({
			time: Math.max(0, feel(begin, swing, humanize)) / cps,
			voice: trigger.voice,
			params: trigger.params,
			duration: (end - begin) / cps
		});
	}
	return events.sort((a, b) => a.time - b.time || a.voice.localeCompare(b.voice));
}
/** Pre-evaluates `cycles` cycles into a JSON event stream (static patterns). */
function patternToEventStream(def, pool, cycles = 1) {
	const tempo = def.tempo ?? 120;
	return {
		tempo,
		duration: cycles / cyclesPerSecond(tempo),
		events: queryEvents(def, 0, cycles, pool)
	};
}
// src/pattern/player.ts
/**
* Plays a pattern on an engine: queries Strudel in small windows on the
* control thread and schedules sample-accurate triggers (lookahead
* scheduling). Pattern and tempo changes take effect from the next window.
*/
var PatternPlayer = class {
	engine;
	pool;
	options;
	#def;
	#start = 0;
	#scheduledUntil = 0;
	#timer;
	#reported = /* @__PURE__ */ new Set();
	#lookahead;
	#interval;
	#startDelay;
	constructor(engine, pool, options = {}) {
		this.engine = engine;
		this.pool = pool;
		this.options = options;
		this.#lookahead = options.lookahead ?? .1;
		this.#interval = options.interval ?? 25;
		this.#startDelay = options.startDelay ?? .05;
	}
	get playing() {
		return this.#def !== void 0;
	}
	#cps() {
		return cyclesPerSecond(this.#def?.tempo ?? 120);
	}
	/** Current position in cycles (fractional), or 0 when stopped. */
	get currentCycle() {
		if (!this.#def) return 0;
		return Math.max(0, (this.engine.currentTime - this.#start) * this.#cps());
	}
	/** Starts playback (applies the pattern's tempo and mixer). */
	async play(def) {
		this.stop();
		this.engine.setTempo(def.tempo ?? 120);
		if (def.mixer) await this.engine.applyMixer(def.mixer);
		this.#def = def;
		this.#start = this.engine.currentTime + this.#startDelay;
		this.#scheduledUntil = 0;
		if (this.#interval > 0) this.#timer = setInterval(() => this.tick(), this.#interval);
		this.tick();
	}
	/** Swaps the pattern while playing (live coding); keeps the position. */
	async update(def, pool) {
		if (pool) this.pool = pool;
		if (!this.#def) return;
		const cycle = this.currentCycle;
		const now = this.engine.currentTime;
		this.#def = def;
		this.#start = now - cycle / this.#cps();
		this.engine.setTempo(def.tempo ?? 120);
		if (def.mixer) await this.engine.applyMixer(def.mixer);
	}
	/** Updates the voice pool (e.g. after voices changed). */
	setVoicePool(pool) {
		this.pool = pool;
	}
	/** Schedules everything up to `now + lookahead`. */
	tick() {
		const def = this.#def;
		if (!def) return;
		const cps = this.#cps();
		const until = (this.engine.currentTime + this.#lookahead - this.#start) * cps;
		if (until <= this.#scheduledUntil) return;
		const unknown = /* @__PURE__ */ new Set();
		const events = queryEvents(def, this.#scheduledUntil, until, this.pool, unknown);
		this.#scheduledUntil = until;
		for (const e of events) {
			const time = this.#start + e.time;
			const id = this.engine.trigger(e.voice, e.params, time);
			this.engine.release(id, time + e.duration);
			this.options.onEvent?.(e, time);
		}
		for (const s of unknown) if (!this.#reported.has(s)) {
			this.#reported.add(s);
			this.options.onUnknownSound?.(s);
		}
	}
	/** Stops scheduling and silences the engine. */
	stop() {
		clearInterval(this.#timer);
		this.#timer = void 0;
		if (this.#def) this.engine.stopAll();
		this.#def = void 0;
	}
};
// src/engine-bridge/base.ts
/** Shared bookkeeping of all engine bridges (ids, voice binding, meters). */
var BaseAudioEngine = class {
	#nextInstanceId = 1;
	#meterListeners = /* @__PURE__ */ new Set();
	allocateInstanceId() {
		return this.#nextInstanceId++;
	}
	emitMeter(meter) {
		for (const listener of this.#meterListeners) listener(meter);
	}
	onMeter(listener) {
		this.#meterListeners.add(listener);
		return () => this.#meterListeners.delete(listener);
	}
	async loadVoice(id, voice) {
		await this.loadVoiceJson(id, serializeVoiceDefinition(voice));
		if (isVoice(voice)) bindVoice(voice, this, id);
	}
};
// src/engine-bridge/native.ts
function nativeBridge() {
	return globalThis.__trommel_native__;
}
function message(err) {
	return err instanceof Error ? err.message : String(err);
}
/** Engine running inside QuickJS (Tauri desktop app, amigo-engine). */
var NativeAudioEngine = class extends BaseAudioEngine {
	#bridge;
	constructor(bridge = nativeBridge(), _config = {}) {
		super();
		if (!bridge) throw new AudioEngineError("no native bridge (globalThis.__trommel_native__) available");
		this.#bridge = bridge;
	}
	get sampleRate() {
		return this.#bridge.sampleRate;
	}
	get currentTime() {
		return this.#bridge.currentTime();
	}
	async loadSample(key, bytes) {
		try {
			this.#bridge.loadSample(key, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
		} catch (err) {
			throw new AudioEngineError(`sample "${key}": ${message(err)}`);
		}
	}
	async loadVoiceJson(id, json) {
		try {
			this.#bridge.loadVoice(id, json);
		} catch (err) {
			throw new VoiceLoadError(id, message(err));
		}
	}
	unloadVoice(id) {
		this.#bridge.unloadVoice(id);
	}
	trigger(voiceId, params = {}, time) {
		return this.#bridge.trigger(voiceId, JSON.stringify(params), time ?? -1);
	}
	release(instanceId, time) {
		this.#bridge.release(instanceId, time ?? -1);
	}
	stop(instanceId) {
		this.#bridge.stop(instanceId);
	}
	stopAll() {
		this.#bridge.stopAll();
	}
	setInstanceParam(instanceId, name, value) {
		this.#bridge.setInstanceParam(instanceId, name, JSON.stringify(value));
	}
	setTrack(trackId, settings) {
		this.#bridge.setTrack(trackId, JSON.stringify(settings));
	}
	setMasterGain(gain) {
		this.#bridge.setMasterGain(gain);
	}
	async applyMixer(config) {
		try {
			this.#bridge.applyMixer(JSON.stringify(config));
		} catch (err) {
			throw new AudioEngineError(`mixer: ${message(err)}`);
		}
	}
	setTempo(bpm) {
		this.#bridge.setTempo(bpm);
	}
	setInterpolation(quality) {
		this.#bridge.setInterpolation(quality);
	}
	/** Polls the native meter (hosts call this from their UI loop). */
	pollMeter() {
		const json = this.#bridge.meter?.();
		if (!json) return void 0;
		const meter = JSON.parse(json);
		this.emitMeter(meter);
		return meter;
	}
	async close() {
		this.#bridge.stopAll();
	}
};
// src/codegen/voice.ts
var RUNTIME = "@amigo/trommel";
var IDENT_RE = /^[A-Za-z_$][\w$]*$/;
function str(s) {
	return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
}
function num(n) {
	return Object.is(n, -0) ? "0" : String(n);
}
/** Prints plain data as a TS literal (single quotes, unquoted keys). */
function literal(value, indent = "") {
	if (typeof value === "string") return str(value);
	if (typeof value === "number") return num(value);
	if (typeof value === "boolean") return String(value);
	if (value === null || value === void 0) return "undefined";
	if (Array.isArray(value)) {
		const items = value.map((v) => literal(v, indent));
		const flat = `[${items.join(", ")}]`;
		return flat.length <= 80 && !flat.includes("\n") ? flat : `[\n${items.map((i) => `${indent}  ${i}`).join(",\n")},\n${indent}]`;
	}
	const entries = Object.entries(value).filter(([, v]) => v !== void 0);
	if (entries.length === 0) return "{}";
	const parts = entries.map(([k, v]) => `${IDENT_RE.test(k) ? k : str(k)}: ${literal(v, `${indent}  `)}`);
	const flat = `{ ${parts.join(", ")} }`;
	return flat.length <= 80 && !flat.includes("\n") ? flat : `{\n${parts.map((p) => `${indent}  ${p}`).join(",\n")},\n${indent}}`;
}
/** Drops keys whose value equals the builder default. */
function withoutDefaults(value, defaults, drop = []) {
	const out = {};
	for (const [k, v] of Object.entries(value)) {
		if (drop.includes(k)) continue;
		if (k in defaults && defaults[k] === v) continue;
		out[k] = v;
	}
	return out;
}
function call(name, args, indent, imports) {
	imports.add(name);
	const body = literal(args, indent);
	return body === "{}" ? `${name}()` : `${name}(${body})`;
}
function sourceCall(s, indent, imports) {
	return call("sample", withoutDefaults(s, {
		rootNote: "C4",
		loop: false,
		startOffset: 0,
		reverse: false,
		detune: 0
	}, ["kind"]), indent, imports);
}
function modulationCall(m, indent, imports) {
	if (m.kind === "envelope") return call("envelope", withoutDefaults(m, {
		amount: 1,
		curve: "exp"
	}, ["kind"]), indent, imports);
	return call("lfo", withoutDefaults(m, {
		phase: 0,
		sync: "free"
	}, ["kind"]), indent, imports);
}
function filterCall(f, indent, imports) {
	return call("filter", withoutDefaults(f, {
		cutoff: 2e4,
		resonance: 0,
		drive: 0
	}), indent, imports);
}
var FX_DEFAULTS = {
	distortion: {
		type: "soft",
		mix: 1
	},
	delay: { pingPong: false },
	reverb: {
		type: "plate",
		size: .5,
		decay: 1.5,
		mix: .3
	},
	chorus: {},
	bitcrusher: { mix: 1 },
	eq3: {
		lowFreq: 250,
		highFreq: 4e3
	},
	compressor: {
		threshold: -18,
		ratio: 4,
		attack: .01,
		release: .1,
		makeup: 0
	},
	limiter: {
		ceiling: -.3,
		release: .05
	}
};
/** Builder call for a voice or mixer FX (`reverb({ mix: 1 })`). */
function fxCall(slot, indent, imports) {
	const { bypass, ...fx } = slot;
	const builder = call(fx.kind, withoutDefaults(fx, FX_DEFAULTS[fx.kind] ?? {}, ["kind"]), indent, imports);
	return bypass ? `{ ...${builder}, bypass: true }` : builder;
}
function list(items, indent) {
	const flat = `[${items.join(", ")}]`;
	if (flat.length <= 80) return flat;
	return `[\n${items.map((i) => `${indent}  ${i}`).join(",\n")},\n${indent}]`;
}
/** Source of the `defineVoice` argument (an object literal). */
function voiceArgument(def) {
	const imports = /* @__PURE__ */ new Set(["defineVoice"]);
	const i1 = "  ";
	const i2 = "    ";
	const lines = [`${i1}source: ${sourceCall(def.source, i1, imports)}`];
	if (def.modulation?.length) lines.push(`${i1}modulation: ${list(def.modulation.map((m) => modulationCall(m, i2, imports)), i1)}`);
	if (def.filter) lines.push(`${i1}filter: ${filterCall(def.filter, i1, imports)}`);
	if (def.fx?.length) lines.push(`${i1}fx: ${list(def.fx.map((f) => fxCall(f, i2, imports)), i1)}`);
	if (def.externalParams?.length) lines.push(`${i1}externalParams: ${literal(def.externalParams, i1)}`);
	if (def.paramBindings && Object.keys(def.paramBindings).length) lines.push(`${i1}paramBindings: ${literal(def.paramBindings, i1)}`);
	const poly = def.polyphony;
	if (poly && poly !== "mono") lines.push(`${i1}polyphony: ${literal(poly.stealing === "oldest" ? { poly: poly.poly } : poly, i1)}`);
	return {
		code: `{\n${lines.join(",\n")},\n}`,
		imports
	};
}
/** A complete new voice file. */
function voiceFile(id, def) {
	const { code, imports } = voiceArgument(def);
	return `import { ${[...imports].sort().join(", ")} } from '${RUNTIME}';\n\nexport const ${id} = defineVoice(${code});\n`;
}
/** Index of the `)` matching the `(` before `start`, skipping strings and comments. */
function matchingParen(src, start) {
	let depth = 1;
	for (let i = start; i < src.length; i++) {
		const c = src[i];
		const next = src[i + 1];
		if (c === "/" && next === "/") {
			i = src.indexOf("\n", i);
			if (i < 0) return -1;
		} else if (c === "/" && next === "*") {
			i = src.indexOf("*/", i + 2) + 1;
			if (i <= 0) return -1;
		} else if (c === "\"" || c === "'" || c === "`") {
			for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
		} else if (c === "(" || c === "[" || c === "{") depth++;
		else if (c === ")" || c === "]" || c === "}") {
			depth--;
			if (depth === 0) return c === ")" ? i : -1;
		}
	}
	return -1;
}
var VoiceRewriteError = class extends Error {};
/** Merges builder names into the `@amigo/trommel` import (or adds one). */
function ensureImports(src, names) {
	const m = /import\s*\{([^}]*)\}\s*from\s*(['"])@amigo\/trommel\2\s*;?/.exec(src);
	if (!m) return `import { ${[...names].sort().join(", ")} } from '${RUNTIME}';\n` + (src.startsWith("\n") ? "" : "\n") + src;
	const existing = (m[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
	const locals = new Set(existing.map((e) => e.split(/\s+as\s+/).at(-1)?.trim()));
	const replacement = `import { ${[...existing, ...[...names].filter((n) => !locals.has(n))].sort((a, b) => a.localeCompare(b)).join(", ")} } from '${RUNTIME}';`;
	return src.slice(0, m.index) + replacement + src.slice(m.index + m[0].length);
}
/**
* Replaces the argument of `export const <id> = defineVoice(...)` with the
* given definition and updates the runtime import.
*/
function updateVoiceSource(src, id, def) {
	const m = new RegExp(`export\\s+const\\s+${id}\\b[^=]*=\\s*defineVoice\\s*(?:<[^>]*>)?\\s*\\(`).exec(src);
	if (!m) throw new VoiceRewriteError(`"export const ${id} = defineVoice(…)" not found — edit this file by hand`);
	const open = m.index + m[0].length;
	const close = matchingParen(src, open);
	if (close < 0) throw new VoiceRewriteError(`unbalanced defineVoice(…) call for "${id}"`);
	const { code, imports } = voiceArgument(def);
	return ensureImports(src.slice(0, open) + code + src.slice(close), imports);
}
/** TS literal of a mixer config, FX as builder calls. */
function mixerLiteral(mixer, imports, indent = "  ") {
	const fxList = (fx, ind) => fx === void 0 ? void 0 : `[${fx.map((f) => fxCall(f, ind, imports)).join(", ")}]`;
	const block = (entries, ind) => {
		const parts = entries.filter(([, v]) => v !== void 0).map(([k, v]) => `${IDENT_RE.test(k) ? k : str(k)}: ${v}`);
		if (parts.length === 0) return "{}";
		const flat = `{ ${parts.join(", ")} }`;
		return flat.length <= 80 ? flat : `{\n${parts.map((p) => `${ind}  ${p}`).join(",\n")},\n${ind}}`;
	};
	const opt = (v) => v === void 0 ? void 0 : literal(v);
	const i2 = `${indent}  `;
	const i3 = `${i2}  `;
	const tracks = mixer.tracks ? block(Object.entries(mixer.tracks).map(([id, t]) => [id, block([
		["gain", opt(t.gain)],
		["pan", opt(t.pan)],
		["mute", opt(t.mute)],
		["solo", opt(t.solo)],
		["fx", fxList(t.fx, i3)],
		["sends", opt(t.sends)]
	], i3)]), i2) : void 0;
	const bus = (b, ind) => block([["gain", opt(b.gain)], ["fx", fxList(b.fx, ind)]], ind);
	const busses = mixer.busses ? block(Object.entries(mixer.busses).map(([id, b]) => [id, bus(b, i3)]), i2) : void 0;
	return block([
		["tracks", tracks],
		["busses", busses],
		["master", mixer.master ? bus(mixer.master, i2) : void 0]
	], indent);
}
// src/codegen/pattern.ts
var PatternSourceError = class extends Error {};
var OPEN = "([{";
var CLOSE = ")]}";
/** Index of the bracket closing the one at `open`, skipping strings/comments. */
function matchBracket(src, open) {
	const stack = [];
	for (let i = open; i < src.length; i++) {
		const c = src[i] ?? "";
		const next = src[i + 1];
		if (c === "/" && next === "/") {
			i = src.indexOf("\n", i);
			if (i < 0) return -1;
		} else if (c === "/" && next === "*") {
			i = src.indexOf("*/", i + 2) + 1;
			if (i <= 0) return -1;
		} else if (c === "\"" || c === "'" || c === "`") {
			for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
		} else if (OPEN.includes(c)) stack.push(CLOSE[OPEN.indexOf(c)] ?? "");
		else if (CLOSE.includes(c)) {
			if (stack.pop() !== c) return -1;
			if (stack.length === 0) return i;
		}
	}
	return -1;
}
/** Splits the inside of a call `(open, close)` into top-level arguments. */
function splitArgs(src, open, close) {
	const args = [];
	let start = open + 1;
	for (let i = open + 1; i < close; i++) {
		const c = src[i] ?? "";
		if (OPEN.includes(c) || c === "\"" || c === "'" || c === "`" || c === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) {
			if (OPEN.includes(c)) i = matchBracket(src, i);
			else if (c === "/") i = src[i + 1] === "/" ? src.indexOf("\n", i) : src.indexOf("*/", i + 2) + 1;
			else for (i++; i < close && src[i] !== c; i++) if (src[i] === "\\") i++;
			if (i < 0) throw new PatternSourceError("unbalanced brackets");
		} else if (c === ",") {
			args.push({
				start,
				end: i
			});
			start = i + 1;
		}
	}
	if (src.slice(start, close).trim()) args.push({
		start,
		end: close
	});
	return args;
}
/** The `stack(...)` of the default export, if any. */
function findStack(src) {
	const def = src.search(/export\s+default\b/);
	if (def < 0) return void 0;
	const m = /\bstack\s*\(/.exec(src.slice(def));
	if (!m) return void 0;
	const open = def + m.index + m[0].length - 1;
	const close = matchBracket(src, open);
	if (close < 0) throw new PatternSourceError("unbalanced stack(...)");
	return {
		open,
		close,
		tracks: splitArgs(src, open, close).map(({ start, end }) => {
			const raw = src.slice(start, end);
			const lead = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/.exec(raw)?.[0].length ?? 0;
			const code = raw.slice(lead).replace(/(?:\s|\/\/[^\n]*$|\/\*[\s\S]*?\*\/)*$/, "");
			return {
				start: start + lead,
				end: start + lead + code.length,
				code
			};
		})
	};
}
function rebuildStack(src, info, codes) {
	const lineStart = src.lastIndexOf("\n", info.open) + 1;
	const indent = /^\s*/.exec(src.slice(lineStart))?.[0] ?? "";
	const inner = codes.length ? `\n${codes.map((c) => `${indent}  ${c}`).join(",\n")},\n${indent}` : "";
	return src.slice(0, info.open + 1) + inner + src.slice(info.close);
}
function requireStack(src) {
	const info = findStack(src);
	if (!info) throw new PatternSourceError("no stack(...) in the default export");
	return info;
}
function replaceTrack(src, index, code) {
	const t = requireStack(src).tracks[index];
	if (!t) throw new PatternSourceError(`no track ${index}`);
	return src.slice(0, t.start) + code + src.slice(t.end);
}
function addTrack(src, code) {
	const info = requireStack(src);
	return rebuildStack(src, info, [...info.tracks.map((t) => t.code), code]);
}
function removeTrack(src, index) {
	const info = requireStack(src);
	return rebuildStack(src, info, info.tracks.filter((_, i) => i !== index).map((t) => t.code));
}
function moveTrack(src, from, to) {
	const info = requireStack(src);
	const codes = info.tracks.map((t) => t.code);
	const [item] = codes.splice(from, 1);
	if (item === void 0) return src;
	codes.splice(Math.max(0, Math.min(codes.length, to)), 0, item);
	return rebuildStack(src, info, codes);
}
/** `{ ... }` argument of `definePattern(...)`, converting a bare export first. */
function definePatternArg(src) {
	let m = /definePattern\s*\(\s*\{/.exec(src);
	if (!m) {
		const d = /export\s+default\s+/.exec(src);
		if (!d) throw new PatternSourceError("no default export");
		const exprStart = d.index + d[0].length;
		const open = src.indexOf("(", exprStart);
		const close = open < 0 ? -1 : matchBracket(src, open);
		if (close < 0) throw new PatternSourceError("cannot find the exported pattern");
		let end = close + 1;
		while (src[end] === "." || /[\w$]/.test(src[end] ?? "")) {
			const paren = src.indexOf("(", end);
			end = matchBracket(src, paren) + 1;
		}
		const expr = src.slice(exprStart, end);
		src = ensureImports(`${src.slice(0, exprStart)}definePattern({\n  pattern: ${expr},\n})${src.slice(end)}`, ["definePattern"]);
		m = /definePattern\s*\(\s*\{/.exec(src);
		if (!m) throw new PatternSourceError("conversion failed");
	}
	const open = m.index + m[0].length - 1;
	return {
		src,
		open,
		close: matchBracket(src, open)
	};
}
/** Sets (or with `undefined` removes) a property of the definePattern argument. */
function setPatternProperty(source, key, valueCode) {
	const { src, open, close } = definePatternArg(source);
	const args = splitArgs(src, open, close);
	const prop = args.find(({ start, end }) => new RegExp(`^\\s*${key}\\s*:`).test(src.slice(start, end)));
	if (prop) {
		if (valueCode === void 0) {
			const after = src[prop.end] === "," ? prop.end + 1 : prop.end;
			return src.slice(0, prop.start) + src.slice(after);
		}
		const raw = src.slice(prop.start, prop.end);
		const lead = raw.length - raw.trimStart().length;
		return `${src.slice(0, prop.start)}${raw.slice(0, lead)}${key}: ${valueCode}${src.slice(prop.end)}`;
	}
	if (valueCode === void 0) return src;
	const last = args.at(-1);
	if (!last) return `${src.slice(0, open + 1)}\n  ${key}: ${valueCode},\n${src.slice(close)}`;
	const comma = src.slice(last.end, close).indexOf(",");
	if (comma >= 0) {
		const pos = last.end + comma + 1;
		return `${src.slice(0, pos)}\n  ${key}: ${valueCode},${src.slice(pos)}`;
	}
	return `${src.slice(0, last.end)},\n  ${key}: ${valueCode}${src.slice(last.end)}`;
}
function setPatternNumber(src, key, value) {
	return setPatternProperty(src, key, value === void 0 ? void 0 : literal(value));
}
function setPatternMixer(src, mixer) {
	if (!mixer) return setPatternProperty(src, "mixer", void 0);
	const imports = /* @__PURE__ */ new Set();
	return ensureImports(setPatternProperty(src, "mixer", mixerLiteral(mixer, imports)), imports);
}
/** Source of a new pattern file. */
function newPatternSource(tracks, tempo = 120) {
	return `import { stack, s } from '@strudel/core';
import { definePattern } from '@amigo/trommel';

export default definePattern({
  pattern: stack(
${tracks.map((t) => `    ${t},`).join("\n")}
  ),
  tempo: ${tempo},
});
`;
}
// src/midi/smf.ts
var MidiFileError = class extends Error {};
function vlq(n) {
	const bytes = [n & 127];
	for (n >>>= 7; n > 0; n >>>= 7) bytes.unshift(n & 127 | 128);
	return bytes;
}
function chunk(type, data) {
	const len = data.length;
	return [...type].map((c) => c.charCodeAt(0)).concat([
		len >>> 24 & 255,
		len >>> 16 & 255,
		len >>> 8 & 255,
		len & 255
	], data);
}
function trackData(events) {
	events.sort((a, b) => a.tick - b.tick || a.order - b.order);
	const out = [];
	let last = 0;
	for (const e of events) {
		out.push(...vlq(e.tick - last), ...e.bytes);
		last = e.tick;
	}
	out.push(0, 255, 47, 0);
	return out;
}
var text = (s) => {
	const out = [];
	for (const ch of s) {
		const c = ch.codePointAt(0) ?? 0;
		if (c < 128) out.push(c);
		else if (c < 2048) out.push(192 | c >> 6, 128 | c & 63);
		else if (c < 65536) out.push(224 | c >> 12, 128 | c >> 6 & 63, 128 | c & 63);
		else out.push(240 | c >> 18, 128 | c >> 12 & 63, 128 | c >> 6 & 63, 128 | c & 63);
	}
	return out;
};
var decodeText = (data) => {
	let out = "";
	for (let i = 0; i < data.length;) {
		const b = data[i++];
		let c = b;
		let extra = 0;
		if (b >= 240) [c, extra] = [b & 7, 3];
		else if (b >= 224) [c, extra] = [b & 15, 2];
		else if (b >= 192) [c, extra] = [b & 31, 1];
		for (; extra > 0 && i < data.length; extra--) c = c << 6 | data[i++] & 63;
		out += String.fromCodePoint(c);
	}
	return out;
};
/** Writes a format-1 SMF (track 0 = tempo map). */
function writeMidiFile(file) {
	const tempoTrack = trackData((file.tempos.length ? file.tempos : [{
		tick: 0,
		bpm: 120
	}]).map((t) => {
		const us = Math.round(6e7 / t.bpm);
		return {
			tick: t.tick,
			order: 0,
			bytes: [
				255,
				81,
				3,
				us >>> 16 & 255,
				us >>> 8 & 255,
				us & 255
			]
		};
	}));
	const tracks = file.tracks.map((t) => {
		const events = [];
		if (t.name) {
			const name = text(t.name);
			events.push({
				tick: 0,
				order: 0,
				bytes: [
					255,
					3,
					...vlq(name.length),
					...name
				]
			});
		}
		for (const c of t.controllers ?? []) events.push({
			tick: c.tick,
			order: 1,
			bytes: [
				176 | c.channel & 15,
				c.controller & 127,
				c.value & 127
			]
		});
		for (const n of t.notes) {
			events.push({
				tick: n.tick + Math.max(1, n.duration),
				order: 0,
				bytes: [
					128 | n.channel & 15,
					n.note & 127,
					0
				]
			});
			events.push({
				tick: n.tick,
				order: 2,
				bytes: [
					144 | n.channel & 15,
					n.note & 127,
					Math.max(1, Math.min(127, n.velocity))
				]
			});
		}
		return trackData(events);
	});
	const count = tracks.length + 1;
	const header = chunk("MThd", [
		0,
		1,
		count >> 8 & 255,
		count & 255,
		file.ppq >> 8 & 255,
		file.ppq & 255
	]);
	return new Uint8Array([
		...header,
		...chunk("MTrk", tempoTrack),
		...tracks.flatMap((t) => chunk("MTrk", t))
	]);
}
/** Parses an SMF (format 0 or 1; SMPTE time division is not supported). */
function parseMidiFile(bytes) {
	let pos = 0;
	const u8 = () => {
		if (pos >= bytes.length) throw new MidiFileError("unexpected end of file");
		return bytes[pos++];
	};
	const u16 = () => u8() << 8 | u8();
	const u32 = () => (u8() << 24 | u8() << 16 | u8() << 8 | u8()) >>> 0;
	const tag = () => String.fromCharCode(u8(), u8(), u8(), u8());
	const readVlq = () => {
		let n = 0;
		for (let i = 0; i < 4; i++) {
			const b = u8();
			n = n << 7 | b & 127;
			if (!(b & 128)) return n;
		}
		throw new MidiFileError("invalid variable-length quantity");
	};
	if (tag() !== "MThd") throw new MidiFileError("not a MIDI file");
	const headerLen = u32();
	const format = u16();
	const ntracks = u16();
	const division = u16();
	pos += headerLen - 6;
	if (format > 1) throw new MidiFileError(`MIDI format ${format} is not supported`);
	if (division & 32768) throw new MidiFileError("SMPTE time division is not supported");
	const file = {
		ppq: division,
		tempos: [],
		tracks: []
	};
	for (let t = 0; t < ntracks && pos < bytes.length; t++) {
		const type = tag();
		const len = u32();
		const end = pos + len;
		if (type !== "MTrk") {
			pos = end;
			continue;
		}
		const track = {
			notes: [],
			controllers: []
		};
		const open = /* @__PURE__ */ new Map();
		let tick = 0;
		let status = 0;
		while (pos < end) {
			tick += readVlq();
			let b = u8();
			if (b === 255) {
				const meta = u8();
				const mlen = readVlq();
				const data = bytes.subarray(pos, pos + mlen);
				pos += mlen;
				if (meta === 81 && mlen === 3) {
					const us = (data[0] ?? 0) << 16 | (data[1] ?? 0) << 8 | (data[2] ?? 0);
					file.tempos.push({
						tick,
						bpm: 6e7 / us
					});
				} else if (meta === 3) track.name = decodeText(data);
				continue;
			}
			if (b === 240 || b === 247) {
				pos += readVlq();
				continue;
			}
			let first;
			if (b & 128) {
				status = b;
				first = u8();
			} else {
				if (!status) throw new MidiFileError("running status without status byte");
				first = b;
				b = status;
			}
			const kind = status & 240;
			const channel = status & 15;
			const second = kind === 192 || kind === 208 ? 0 : u8();
			const key = channel * 128 + first;
			if (kind === 144 && second > 0) open.set(key, {
				tick,
				velocity: second
			});
			else if (kind === 128 || kind === 144 && second === 0) {
				const on = open.get(key);
				if (on) {
					track.notes.push({
						tick: on.tick,
						duration: tick - on.tick,
						channel,
						note: first,
						velocity: on.velocity
					});
					open.delete(key);
				}
			} else if (kind === 176) track.controllers?.push({
				tick,
				channel,
				controller: first,
				value: second
			});
		}
		for (const [key, on] of open) track.notes.push({
			tick: on.tick,
			duration: tick - on.tick,
			channel: Math.floor(key / 128),
			note: key % 128,
			velocity: on.velocity
		});
		track.notes.sort((a, c) => a.tick - c.tick || a.note - c.note);
		pos = end;
		if (track.notes.length || track.controllers?.length || track.name) file.tracks.push(track);
	}
	file.tempos.sort((a, c) => a.tick - c.tick);
	return file;
}
// src/midi/gm.ts
/** General MIDI percussion (channel 10) mapping. */
/** GM drum note → Trommel voice name (Strudel alias targets). */
var GM_DRUMS = {
	35: "kick",
	36: "kick",
	37: "rimshot",
	38: "snare",
	39: "clap",
	40: "snare",
	41: "lowtom",
	42: "hihat",
	43: "lowtom",
	44: "hihat",
	45: "midtom",
	46: "openhat",
	47: "midtom",
	48: "hitom",
	49: "crash",
	50: "hitom",
	51: "ride",
	56: "cowbell",
	57: "crash",
	59: "ride"
};
/** Voice name → canonical GM note. */
var GM_NOTE_FOR_VOICE = {
	kick: 36,
	rimshot: 37,
	snare: 38,
	clap: 39,
	lowtom: 41,
	hihat: 42,
	midtom: 45,
	openhat: 46,
	hitom: 48,
	crash: 49,
	ride: 51,
	cowbell: 56
};
// src/midi/pattern-midi.ts
/** Pattern ↔ MIDI conversion (export to DAWs, import as step tracks). */
/** GM note of a voice if it is a drum voice (by name or Strudel alias). */
function gmNoteOf(voice) {
	return GM_NOTE_FOR_VOICE[voice] ?? GM_NOTE_FOR_VOICE[STRUDEL_ALIASES[voice] ?? ""];
}
/**
* Exports a pattern as SMF data: one track per voice; drum voices on
* channel 10 with GM notes, other voices on their own channel with
* `rootNote + pitch` as note number.
*/
function patternToMidi(def, pool, options = {}) {
	const cycles = options.cycles ?? 1;
	const ppq = options.ppq ?? 480;
	const tempo = def.tempo ?? 120;
	const events = queryEvents({
		...def,
		humanize: 0
	}, 0, cycles, pool);
	const toTick = (seconds) => Math.round(seconds * tempo / 60 * ppq);
	const byVoice = /* @__PURE__ */ new Map();
	let nextChannel = 0;
	const channels = /* @__PURE__ */ new Map();
	for (const e of events) {
		const gm = gmNoteOf(e.voice);
		let channel = 9;
		if (gm === void 0) {
			if (!channels.has(e.voice)) {
				if (nextChannel === 9) nextChannel++;
				channels.set(e.voice, Math.min(15, nextChannel++));
			}
			channel = channels.get(e.voice) ?? 0;
		}
		const root = pool.get(e.voice)?.rootMidi ?? 60;
		const pitch = typeof e.params.pitch === "number" ? e.params.pitch : 0;
		const velocity = typeof e.params.velocity === "number" ? e.params.velocity : 1;
		const note = {
			tick: toTick(e.time),
			duration: Math.max(1, toTick(e.duration)),
			channel,
			note: Math.max(0, Math.min(127, Math.round(gm ?? root + pitch))),
			velocity: Math.max(1, Math.min(127, Math.round(velocity * 127)))
		};
		byVoice.set(e.voice, [...byVoice.get(e.voice) ?? [], note]);
	}
	return {
		ppq,
		tempos: [{
			tick: 0,
			bpm: tempo
		}],
		tracks: [...byVoice].map(([name, notes]) => ({
			name,
			notes
		}))
	};
}
/** Lists the channels of a MIDI file (for the voice-assignment dialog). */
function midiChannels(file) {
	const out = /* @__PURE__ */ new Map();
	file.tracks.forEach((t, track) => {
		for (const n of t.notes) {
			const key = `${track}:${n.channel}`;
			const info = out.get(key) ?? {
				key,
				track,
				channel: n.channel,
				name: t.name,
				notes: 0,
				isDrums: n.channel === 9,
				noteNumbers: []
			};
			info.notes++;
			if (!info.noteNumbers.includes(n.note)) info.noteNumbers.push(n.note);
			out.set(key, info);
		}
	});
	return [...out.values()].map((c) => ({
		...c,
		noteNumbers: c.noteNumbers.sort((a, b) => a - b)
	}));
}
/** Suggested voice for a drum note (GM mapping), if any. */
function suggestDrumVoice(note) {
	return GM_DRUMS[note];
}
/**
* Quantizes a MIDI file onto step tracks. `assign(note, channelKey)`
* returns the voice for a note (or `undefined` to drop it). One bar
* (= one Strudel cycle) is 4 quarter notes.
*/
function midiToStepTracks(file, assign, stepsPerBar = 16) {
	const tempo = file.tempos[0]?.bpm ?? 120;
	const ticksPerBar = file.ppq * 4;
	const ticksPerStep = ticksPerBar / stepsPerBar;
	let lastTick = 0;
	for (const t of file.tracks) for (const n of t.notes) lastTick = Math.max(lastTick, n.tick + 1);
	const bars = Math.max(1, Math.ceil(lastTick / ticksPerBar));
	const total = bars * stepsPerBar;
	const tracks = /* @__PURE__ */ new Map();
	let offGrid = 0;
	file.tracks.forEach((t, track) => {
		for (const n of t.notes) {
			const voice = assign(n, `${track}:${n.channel}`);
			if (!voice) continue;
			const exact = n.tick / ticksPerStep;
			const step = Math.round(exact);
			if (Math.abs(exact - step) > .05) offGrid++;
			if (step >= total) continue;
			const st = tracks.get(voice) ?? {
				voice,
				steps: Array.from({ length: total }, () => ({
					on: false,
					velocity: 1
				}))
			};
			st.steps[step] = {
				on: true,
				velocity: Math.round(n.velocity / 127 * 100) / 100
			};
			if (n.channel !== 9) {
				st.notes ??= Array.from({ length: total }, () => null);
				st.notes[step] = n.note;
			}
			tracks.set(voice, st);
		}
	});
	return {
		tempo: Math.round(tempo * 100) / 100,
		bars,
		stepsPerBar,
		tracks: [...tracks.values()],
		offGrid
	};
}
/** Strudel code of an imported step track (`s(...)` or `note(...).s(...)`). */
function stepTrackCode(track, bars) {
	const tokens = track.steps.map((st, i) => st.on ? track.notes ? String(track.notes[i] ?? 60) : track.voice : "~");
	const velocities = new Set(track.steps.filter((st) => st.on).map((st) => st.velocity));
	let code = track.notes ? `note("${tokens.join(" ")}").s("${track.voice}")` : `s("${tokens.join(" ")}")`;
	if (velocities.size > 1) code += `.gain("${track.steps.map((st) => st.on ? st.velocity : 1).join(" ")}")`;
	else if (velocities.size === 1 && !velocities.has(1)) code += `.gain(${[...velocities][0]})`;
	if (bars > 1) code += `.slow(${bars})`;
	return code;
}
// src/core.ts
/** `defineConfig` for `trommel.config.ts` (identity, typed). */
function defineConfig(config) {
	return config;
}
export { AudioEngineError, DEFAULT_TEMPO, NativeAudioEngine, PatternPlayer, PatternSourceError, STRUDEL_ALIASES, VoiceDefinitionError, VoiceLoadError, VoiceRewriteError, addTrack, bitcrusher, chorus, compressor, cyclesPerSecond, defineConfig, definePattern, defineVoice, delay, deserializeVoiceDefinition, distortion, ensureImports, envelope, eq3, filter, findStack, fxCall, hapToTrigger, initStrudel, isStrudelPattern, isTrommelPattern, isVoice, lfo, limiter, literal, matchBracket, midiChannels, midiToNote, midiToStepTracks, mixerLiteral, moveTrack, newPatternSource, noteToMidi, parseMidiFile, patternDefinitionOf, patternToEventStream, patternToMidi, queryEvents, removeTrack, replaceTrack, resolveVoice, reverb, sample, serializeVoiceDefinition, setPatternMixer, setPatternNumber, setPatternProperty, stepTrackCode, dist_exports as strudelCore, strudelModules, suggestDrumVoice, updateVoiceSource, voiceArgument, voiceDefinitionOf, voiceFile, voicePool, writeMidiFile };
