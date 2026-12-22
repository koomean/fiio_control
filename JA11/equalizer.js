// These curves are local starting points. Device programs come from WebHID.
const makeCurve = (points, masterGain = 0) => ({
  masterGain,
  bands: points.map(([freq, gain, q, type = "PK"]) => ({ type, freq, gain, q })),
});

export const curves = {
  studio: makeCurve([[60, 4, 0.7], [250, -3.5, 0.7], [1000, 3, 0.7], [3500, -2.5, 0.8], [11000, 4, 0.6]]),
  warm: makeCurve([[100, 4, 0.7, "LSC"], [300, 1.5, 0.9], [900, 0, 1], [3200, -1, 1], [8500, -2, 0.7, "HSC"]], -4),
  bright: makeCurve([[80, -2, 0.7, "LSC"], [300, -1, 1], [1200, 1, 0.8], [3600, 2, 1], [9400, 3, 0.7, "HSC"]], -3),
  flat: makeCurve([[100, 0, 0.7], [500, 0, 0.7], [1000, 0, 0.7], [2500, 0, 0.7], [10000, 0, 0.7]]),
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function coefficients(band, sampleRate = 48000) {
  const gain = Number(band.gain);
  const frequency = clamp(Number(band.freq), 20, sampleRate * 0.49);
  const q = clamp(Number(band.q), 0.1, 10);
  const A = 10 ** (gain / 40);
  const w0 = (2 * Math.PI * frequency) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const alpha = sin / (2 * q);

  if (band.type === "PK") {
    return { b0: 1 + alpha * A, b1: -2 * cos, b2: 1 - alpha * A, a0: 1 + alpha / A, a1: -2 * cos, a2: 1 - alpha / A };
  }

  const beta = 2 * Math.sqrt(A) * alpha;
  if (band.type === "LSC") {
    return {
      b0: A * ((A + 1) - (A - 1) * cos + beta),
      b1: 2 * A * ((A - 1) - (A + 1) * cos),
      b2: A * ((A + 1) - (A - 1) * cos - beta),
      a0: (A + 1) + (A - 1) * cos + beta,
      a1: -2 * ((A - 1) + (A + 1) * cos),
      a2: (A + 1) + (A - 1) * cos - beta,
    };
  }
  return {
    b0: A * ((A + 1) + (A - 1) * cos + beta),
    b1: -2 * A * ((A - 1) + (A + 1) * cos),
    b2: A * ((A + 1) + (A - 1) * cos - beta),
    a0: (A + 1) - (A - 1) * cos + beta,
    a1: 2 * ((A - 1) - (A + 1) * cos),
    a2: (A + 1) - (A - 1) * cos - beta,
  };
}

function filterGainAt(band, frequency, sampleRate = 48000) {
  if (Number(band.gain) === 0) return 0;
  const c = coefficients(band, sampleRate);
  const w = (2 * Math.PI * frequency) / sampleRate;
  const cos1 = Math.cos(w), sin1 = Math.sin(w), cos2 = Math.cos(2 * w), sin2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * cos1 + c.b2 * cos2;
  const ni = -c.b1 * sin1 - c.b2 * sin2;
  const dr = c.a0 + c.a1 * cos1 + c.a2 * cos2;
  const di = -c.a1 * sin1 - c.a2 * sin2;
  return 10 * Math.log10((nr * nr + ni * ni) / Math.max(1e-12, dr * dr + di * di));
}

export function responseAt(state, frequency) {
  return state.masterGain + state.bands.reduce((sum, band) => sum + filterGainAt(band, frequency), 0);
}
