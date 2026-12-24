/**
 * Remote descriptors shared by the Host Typert manifest and the Client Remote
 * contribution. Codecs are deliberately schema-shaped strict codecs: the
 * Gateway only calls `codec.create().parse(value)` and carries lossless JSON,
 * so the local plugin needs no runtime Zod dependency.
 */
const SOURCE = Object.freeze({ file: 'lib/wire.js', line: 1, column: 1 });

export function strictCodec(typeSymbol) {
  return Object.freeze({
    mode: 'strict',
    typeSymbol,
    create: () => ({
      parse(value) {
        return value;
      },
    }),
  });
}

const RESULT = strictCodec('@local/dsh-voice-operator#VoiceJsonResult');

function param(name) {
  return Object.freeze({
    name,
    wire: name,
    source: 'json',
    codec: strictCodec(`@local/dsh-voice-operator#VoiceParam/${name}`),
  });
}

function descriptor(method, parameters = []) {
  return Object.freeze({
    id: `@local/dsh-voice-operator#voiceOperator/${method}`,
    service: 'voiceOperator',
    namespace: 'voiceOperator',
    method,
    invocation: Object.freeze({ kind: 'direct' }),
    parameters: Object.freeze(parameters),
    result: RESULT,
    sourceLocation: SOURCE,
  });
}

export const VOICE_INVOCATIONS = Object.freeze([
  descriptor('snapshot', [param('scopeId')]),
  descriptor('overview', [param('activeSessionId')]),
  descriptor('ownerMessage', [param('text'), param('scopeId')]),
  descriptor('voiceSpeculativeEvent', [param('event')]),
  descriptor('voiceSpeculativeStatus', []),
  descriptor('voiceSpeculativeCancel', [param('reason')]),
  descriptor('transcribe', [param('audioData'), param('mime'), param('language')]),
  descriptor('synthesize', [param('text')]),
  descriptor('ackSpeech', [param('id')]),
  descriptor('interruptSpeech', [param('id'), param('fraction')]),
  descriptor('stopSpeech', []),
  descriptor('updateDraft', [param('briefText'), param('scopeId')]),
  descriptor('confirmBrief', [param('draftId'), param('briefHash'), param('scopeId')]),
  descriptor('cancelTask', [param('reason'), param('scopeId')]),
  descriptor('resetTask', [param('scopeId')]),
  descriptor('answerApproval', [param('id'), param('decision'), param('scopeId')]),
  descriptor('answerQuestion', [param('id'), param('answersJson'), param('scopeId')]),
  descriptor('setExecutorModel', [param('provider'), param('model'), param('reasoningEffort'), param('scopeId')]),
  descriptor('selectExecutor', [param('sessionId'), param('scopeId')]),
  descriptor('updateOptions', [param('optionsJson'), param('scopeId')]),
  descriptor('loadModel', [param('model')]),
  descriptor('cancelLoadModel', []),
  descriptor('modelStatus', [param('model')]),
  descriptor('unloadModel', [param('model')]),
  descriptor('ackUiAction', [param('id')]),
  descriptor('ackResultNotice', [param('scopeId')]),
  descriptor('shutdownVoice', [param('scopeId')]),
  descriptor('ensureLoopback', []),
  descriptor('poll', [param('activeSessionId')]),
  descriptor('clientTrace', [param('entryJson'), param('scopeId')]),
  descriptor('reportNativeStatus', [param('statusJson')]),
  descriptor('ackOpenSession', [param('id')]),
]);

export const VOICE_REMOTE = Object.freeze({
  package: '@local/dsh-voice-operator',
  descriptors: VOICE_INVOCATIONS,
});

export const VOICE_METHODS = Object.freeze(VOICE_INVOCATIONS.map((item) => item.method));
