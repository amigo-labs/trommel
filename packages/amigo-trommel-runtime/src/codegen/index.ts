// Writing voice and pattern definitions back into TypeScript source. Shared
// by the editor and the agent tools (docs/specs/audio/mcp.md), so both
// produce exactly the same edits.

export {
  ensureImports,
  fxCall,
  literal,
  mixerLiteral,
  updateVoiceSource,
  voiceArgument,
  voiceFile,
  VoiceRewriteError,
  type GeneratedArgument,
} from './voice.js';
export {
  addTrack,
  findStack,
  matchBracket,
  moveTrack,
  newPatternSource,
  PatternSourceError,
  removeTrack,
  replaceTrack,
  setPatternMixer,
  setPatternNumber,
  setPatternProperty,
  type StackInfo,
} from './pattern.js';
