import { runVoiceScenario, scenarioFromTrace, VirtualClock } from 'vocal-stack/testing';
import { countSpeechCharacters } from 'vocal-stack/text';
import {
  createVoiceTraceRecorder,
  exportVoiceTraceJson,
  parseVoiceTraceJson,
  parseVoiceTraceJsonl,
} from 'vocal-stack/trace';
import { createVoicePipeline } from 'vocal-stack/turn';

const sampleDeltas = [
  '## Weekend trail update. ',
  'The **north loop** ',
  'is open this morning. ',
  'Check [the trail map]',
  '(https://example.com/trails) ',
  'before heading out. ',
  'Rain is expected after noon. ',
];
const maxUploadBytes = 2_000_000;
const element = (id) => document.getElementById(id);
const startButton = element('start-btn');
const sourceStallButton = element('source-stall-btn');
const failureButton = element('failure-btn');
const interruptButton = element('interrupt-btn');
const downloadButton = element('download-trace-btn');
const metadataButton = element('download-metadata-btn');
const replayButton = element('replay-trace-btn');
const uploadButton = element('upload-trace-btn');
const traceInput = element('trace-file');
let activeTurn;
let trace;
let metadata;
let replayPlan;
let busy = false;

function setStatus(id, text, tone = 'idle') {
  const status = element(id);
  status.textContent = text;
  status.dataset.tone = tone;
}

function updateControls() {
  startButton.disabled = busy;
  sourceStallButton.disabled = busy;
  failureButton.disabled = busy;
  interruptButton.disabled = !activeTurn || activeTurn.signal.aborted;
  downloadButton.disabled = busy || !trace;
  metadataButton.disabled = busy || !metadata;
  replayButton.disabled = busy || !replayPlan;
  uploadButton.disabled = busy;
}

/** Wait using an abortable timer so both simulation adapters release resources. */
function delay(ms, signal) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const finish = (elapsed) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve(elapsed);
    };
    const abort = () => finish(false);
    const timer = setTimeout(() => finish(true), ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function addChunk(id, text, cue = false) {
  const chunk = document.createElement('span');
  chunk.className = cue ? 'chunk chunk--cue' : 'chunk';
  if (cue) chunk.title = 'Requested cue';
  chunk.textContent = text;
  element(id).appendChild(chunk);
}

function displayHeard(heard, characters) {
  element('heard-output').textContent = heard || 'No playback was acknowledged.';
  element('ack-progress').textContent =
    `${characters} ${characters === 1 ? 'character' : 'characters'} acknowledged`;
}

function showResult(result) {
  const { metrics } = result;
  element('stat-outcome').textContent = result.outcome;
  element('stat-generated').textContent = metrics.generatedCharacters;
  element('stat-heard').textContent = metrics.acknowledgedCharacters;
  element('stat-ttft').textContent =
    metrics.timeToFirstInputDeltaMs === undefined
      ? '—'
      : `${Math.round(metrics.timeToFirstInputDeltaMs)} ms`;
  element('stat-segments').textContent = metrics.segmentCount;
  element('stat-stalls').textContent = metrics.stallCount;
  element('stats').hidden = false;
  displayHeard(result.heardText, metrics.acknowledgedCharacters);

  switch (result.outcome) {
    case 'completed':
      setStatus(
        'run-status',
        'Turn completed. All speech segments were acknowledged.',
        'completed'
      );
      break;
    case 'interrupted':
      setStatus(
        'run-status',
        'Barge-in stopped the turn. Acknowledged playback was preserved.',
        'interrupted'
      );
      break;
    case 'failed': {
      const code = result.error?.code;
      const details = {
        VOICE_SOURCE_READ_TIMEOUT:
          'The model stopped sending text. Confirmed playback was preserved.',
        VOICE_PLAYBACK_TIMEOUT: 'Playback acknowledgement timed out.',
      };
      setStatus('run-status', `${details[code] ?? 'The turn failed.'} ${code ?? ''}`, 'failed');
      break;
    }
  }
}

function setRecordedTraces(fullTrace, metadataTrace) {
  trace = fullTrace;
  metadata = metadataTrace;
  replayPlan = scenarioFromTrace(trace);
  element('trace-summary').textContent =
    `Trace v${trace.schemaVersion} · ${trace.events.length} events · ${Math.round(trace.durationMs)} ms · ` +
    'Metadata excludes speech. Replay fixture contains synthetic text.';
  setStatus('replay-output', 'Replay runs locally with a virtual clock.');
}

async function runTurn(scenario) {
  if (busy) return;
  const stallSource = scenario === 'source-stall';
  const stallPlayback = scenario === 'playback-timeout';
  busy = true;
  trace = undefined;
  metadata = undefined;
  replayPlan = undefined;
  for (const id of ['raw-output', 'clean-output', 'ack-progress']) element(id).textContent = '';
  element('heard-output').textContent = 'Waiting for playback acknowledgements…';
  element('stats').hidden = true;
  element('export-output').hidden = true;
  element('trace-summary').textContent = 'Recording this synthetic turn.';
  setStatus('replay-output', 'Replay will be available when the turn ends.');
  setStatus('run-status', 'Waiting for the first model delta.', 'running');

  const metadataRecorder = createVoiceTraceRecorder();
  const replayRecorder = createVoiceTraceRecorder({ content: 'full' });
  const pipeline = createVoicePipeline({
    text: { minChars: 16, targetChars: 72, maxChars: 160, maxWaitMs: 360 },
    playback: { timeoutMs: 650 },
    limits: {
      timeoutMs: 6_000,
      maxQueuedEvents: 32,
      maxTextCodeUnits: 4_096,
      ...(stallSource ? { sourceReadTimeoutMs: 1_000 } : {}),
    },
    stallCues: { enabled: true, delayMs: 260, text: 'One moment.' },
    trace: { sinks: [metadataRecorder, replayRecorder] },
  });
  const turn = pipeline.startTurn({
    id: 'weekend-trail-demo',
    source: async function* (signal) {
      turn.recordStage({ stage: 'llm', phase: 'start' });
      if (!(await delay(340, signal))) return;
      turn.recordStage({ stage: 'llm', phase: 'first-output' });
      for (const delta of sampleDeltas) {
        setStatus(
          'run-status',
          'Streaming model deltas and confirming simulated playback.',
          'running'
        );
        addChunk('raw-output', delta);
        yield delta;
        if (stallSource) {
          setStatus('run-status', 'Waiting for the next model delta…', 'running');
          await delay(6_000, signal);
          return;
        }
        if (!(await delay(115, signal))) return;
      }
      turn.recordStage({ stage: 'llm', phase: 'end' });
    },
  });
  activeTurn = turn;
  updateControls();

  let heard = '';
  let acknowledged = 0;
  try {
    for await (const event of turn.events) {
      if (event.type === 'stall.cue.requested') {
        addChunk('clean-output', `Cue requested: ${event.text}`, true);
      }
      if (event.type === 'speech.ended' && stallPlayback) {
        setStatus(
          'run-status',
          'Model stream ended. Waiting for the missing playback acknowledgement.',
          'running'
        );
      }
      if (event.type !== 'speech.segment' || turn.signal.aborted) continue;
      const { segment } = event;
      addChunk('clean-output', segment.text);
      if (stallPlayback && segment.sequence >= 1) continue;
      const chars = countSpeechCharacters(segment.text);
      turn.recordStage({ stage: 'playback', phase: 'start', operationId: segment.id });
      turn.recordStage({ stage: 'playback', phase: 'first-output', operationId: segment.id });
      if (!(await delay(85, turn.signal))) continue;
      turn.recordStage({ stage: 'playback', phase: 'end', operationId: segment.id });
      turn.acknowledgePlayback({ segmentId: segment.id, charactersPlayed: chars, audioMs: 85 });
      heard += segment.text;
      acknowledged += chars;
      displayHeard(heard, acknowledged);
    }
    showResult(await turn.result);
    setRecordedTraces(replayRecorder.getTrace(turn.id), metadataRecorder.getTrace(turn.id));
  } catch (error) {
    turn.failPlayback(error);
    setStatus('run-status', 'The demo could not finish. Start a new turn to retry.', 'failed');
  } finally {
    activeTurn = undefined;
    busy = false;
    updateControls();
  }
}

function download(kind) {
  const value = kind === 'metadata' ? metadata : trace;
  if (!value) return;
  const url = URL.createObjectURL(
    new Blob([exportVoiceTraceJson(value)], { type: 'application/json' })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `vocal-stack-${kind}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  const exported = element('export-output');
  exported.textContent =
    kind === 'metadata'
      ? 'Metadata exported without speech text.'
      : 'Trace downloaded for local replay.';
  exported.hidden = false;
}

async function replay() {
  if (!trace || !replayPlan || busy) return;
  busy = true;
  updateControls();
  const original = trace;
  const plan = replayPlan;
  setStatus('replay-output', 'Replaying against a virtual clock…');
  try {
    const result = await runVoiceScenario({
      pipeline: createVoicePipeline({ clock: new VirtualClock(), ...plan.pipelineOptions }),
      turnId: original.turnId,
      timeline: plan.timeline,
    });
    const recordedSegments = original.events.filter((event) => event.type === 'speech.segment');
    const segmentMatches =
      recordedSegments.length === result.turn.emittedSegments.length &&
      recordedSegments.every((segment, index) => {
        const emitted = result.turn.emittedSegments[index];
        return segment.text === emitted.text && segment.boundary === emitted.boundary;
      });
    const heardCharacters = original.events.reduce((counts, event) => {
      if (event.type === 'playback.acknowledged')
        counts.set(event.segmentId, event.charactersPlayed);
      return counts;
    }, new Map());
    const recordedCount = [...heardCharacters.values()].reduce((sum, count) => sum + count, 0);
    const matches =
      original.outcome === result.turn.outcome &&
      original.errorCode === result.turn.error?.code &&
      result.turn.metrics.acknowledgedCharacters === recordedCount &&
      segmentMatches &&
      result.pendingTimerCount === 0;
    setStatus(
      'replay-output',
      `${matches ? 'Replay matched' : 'Replay differs'} · ${result.turn.outcome} · ` +
        `${result.turn.metrics.acknowledgedCharacters} characters acknowledged · ` +
        `${result.pendingTimerCount} pending timers`,
      matches ? 'completed' : 'failed'
    );
  } catch {
    setStatus(
      'replay-output',
      'Replay failed. Check the trace and playback acknowledgements.',
      'failed'
    );
  } finally {
    busy = false;
    updateControls();
  }
}

async function loadTrace() {
  const file = traceInput.files?.[0];
  if (!file || busy) return;
  busy = true;
  updateControls();
  try {
    if (file.size > maxUploadBytes) {
      setStatus('replay-output', 'Trace exceeds the 2 MB upload limit.', 'failed');
      return;
    }
    const contents = await file.text();
    element('export-output').hidden = true;
    const loaded = file.name.toLowerCase().endsWith('.jsonl')
      ? parseVoiceTraceJsonl(contents)
      : parseVoiceTraceJson(contents);
    if (loaded.content === 'none') {
      trace = undefined;
      metadata = loaded;
      replayPlan = undefined;
      element('trace-summary').textContent =
        `Metadata trace v${loaded.schemaVersion} · ${loaded.events.length} events · speech omitted`;
      setStatus('replay-output', 'Metadata loaded. Replay requires a trace containing text.');
      return;
    }
    const plan = scenarioFromTrace(loaded);
    if (plan.requiresTransforms) {
      setStatus(
        'replay-output',
        'This trace requires the original application transforms.',
        'failed'
      );
      return;
    }
    metadata = undefined;
    trace = loaded;
    replayPlan = plan;
    element('trace-summary').textContent =
      `Uploaded trace v${loaded.schemaVersion} · ${loaded.events.length} events · content ${loaded.content}`;
    setStatus('replay-output', 'Trace loaded. Replay runs locally.');
  } catch {
    setStatus(
      'replay-output',
      'Could not load the trace. Use a supported JSON or JSONL export.',
      'failed'
    );
  } finally {
    traceInput.value = '';
    busy = false;
    updateControls();
  }
}

startButton.addEventListener('click', () => void runTurn('complete'));
sourceStallButton.addEventListener('click', () => void runTurn('source-stall'));
failureButton.addEventListener('click', () => void runTurn('playback-timeout'));
interruptButton.addEventListener('click', () => {
  activeTurn?.interrupt({ reason: 'barge-in' });
  updateControls();
});
metadataButton.addEventListener('click', () => download('metadata'));
downloadButton.addEventListener('click', () => download('trace'));
replayButton.addEventListener('click', () => void replay());
uploadButton.addEventListener('click', () => traceInput.click());
traceInput.addEventListener('change', () => void loadTrace());
