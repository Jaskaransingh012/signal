export function createCallAudio<Speaker extends string = "local" | "peer">(
  onSpeaking: (speaker: Speaker, speaking: boolean) => void,
) {
  const context = new AudioContext();
  const inputs = new Map<
    Speaker,
    {
      source: MediaStreamAudioSourceNode;
      analyser: AnalyserNode;
      speaking: boolean;
    }
  >();
  const samples = new Float32Array(1024);
  let interval: ReturnType<typeof setInterval> | undefined;
  let frame = 0;
  const tones = new Set<OscillatorNode>();

  function stopRingtone() {
    clearInterval(interval);
    interval = undefined;
    for (const tone of tones) tone.stop();
  }

  function ring(direction: "incoming" | "outgoing") {
    stopRingtone();
    const frequencies =
      direction === "incoming" ? [523.25, 659.25, 587.33] : [440, 480];
    const play = () => {
      if (context.state !== "running") return;
      for (const [index, frequency] of frequencies.entries()) {
        const tone = context.createOscillator();
        const volume = context.createGain();
        const start =
          context.currentTime + (direction === "incoming" ? index * 0.16 : 0);
        const end = start + (direction === "incoming" ? 0.28 : 0.55);
        tone.type = "sine";
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0, start);
        volume.gain.linearRampToValueAtTime(0.035, start + 0.045);
        volume.gain.exponentialRampToValueAtTime(0.0001, end);
        tone.connect(volume).connect(context.destination);
        tones.add(tone);
        tone.onended = () => {
          tones.delete(tone);
          tone.disconnect();
          volume.disconnect();
        };
        tone.start(start);
        tone.stop(end);
      }
    };
    play();
    interval = setInterval(play, direction === "incoming" ? 2200 : 2700);
  }

  function sample() {
    for (const [speaker, input] of inputs) {
      input.analyser.getFloatTimeDomainData(samples);
      let power = 0;
      for (const value of samples) power += value * value;
      const speaking =
        Math.sqrt(power / samples.length) > (input.speaking ? 0.018 : 0.035);
      if (speaking !== input.speaking) {
        input.speaking = speaking;
        onSpeaking(speaker, speaking);
      }
    }
    frame = requestAnimationFrame(sample);
  }

  function unmonitor(speaker: Speaker) {
    const input = inputs.get(speaker);
    input?.source.disconnect();
    input?.analyser.disconnect();
    inputs.delete(speaker);
  }

  return {
    unmonitor,
    resume: () => {
      void context.resume().catch(() => {});
    },
    ring,
    stopRingtone,
    monitor(speaker: Speaker, stream: MediaStream) {
      unmonitor(speaker);
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = samples.length;
      source.connect(analyser);
      inputs.set(speaker, { source, analyser, speaking: false });
      if (!frame) frame = requestAnimationFrame(sample);
    },
    close() {
      stopRingtone();
      cancelAnimationFrame(frame);
      for (const input of inputs.values()) {
        input.source.disconnect();
        input.analyser.disconnect();
      }
      inputs.clear();
      void context.close().catch(() => {});
    },
  };
}
