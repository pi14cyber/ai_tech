/**
 * Host Typert manifest for `@local/dsh-voice-operator`, exported as
 * `./typert` so the DSH Typert Loader registers the `voiceOperator` Remote
 * invocations whenever this bundle mounts.
 */
import { VOICE_INVOCATIONS } from './wire.js';

export const TYPERT = Object.freeze({
  package: '@local/dsh-voice-operator',
  face: 'host',
  schemas: Object.freeze([]),
  invocations: VOICE_INVOCATIONS,
  model: Object.freeze({
    services: Object.freeze([]),
    events: Object.freeze([]),
    objects: Object.freeze([]),
  }),
});

export default TYPERT;
