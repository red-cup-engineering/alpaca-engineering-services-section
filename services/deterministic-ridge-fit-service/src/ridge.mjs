const admissible = value =>
  (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) &&
  Number.isFinite(Number(value));

const finite = (value, label) => {
  const number = Number(value);
  if (!Number.isFinite(number) || Object.is(number, -0)) throw new TypeError(`${label}-invalid`);
  return number;
};
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const deviation = (values) => {
  const center = mean(values);
  return Math.sqrt(values.reduce((sum, value) => sum + (value - center) ** 2, 0) / Math.max(1, values.length - 1));
};

function solve(matrix, vector, pivotRows) {
  const size = vector.length, augmented = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    if (pivotRows) for (let row = column + 1; row < size; row += 1) if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
    [augmented[column], augmented[pivot]] = [augmented[pivot], augmented[column]];
    const divisor = augmented[column][column];
    if (Math.abs(divisor) < 1e-12) throw new RangeError("singular-training-matrix");
    for (let cursor = column; cursor <= size; cursor += 1) augmented[column][cursor] /= divisor;
    for (let row = 0; row < size; row += 1) if (row !== column) {
      const factor = augmented[row][column];
      for (let cursor = column; cursor <= size; cursor += 1) augmented[row][cursor] -= factor * augmented[column][cursor];
    }
  }
  return augmented.map((row) => row[size]);
}

// A supplied design already includes any intercept and scaling. Penalize
// every column. Preserve the order of additions and elimination so journals
// reproduce the same floating-point coefficients on replay.
export function fitRidgeDesign({ rows, targets, lambda = 1 } = {}) {
  const width = rows?.[0]?.length;
  if (!Array.isArray(rows) || !Number.isSafeInteger(width) || width < 1 ||
      !Array.isArray(targets) || targets.length !== rows.length ||
      !Number.isFinite(lambda) || lambda <= 0) throw new TypeError("ridge-design-invalid");
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== width || row.includes(undefined) ||
        !row.every(Number.isFinite)) throw new TypeError("ridge-design-row-invalid");
  }
  for (const target of targets) if (!Number.isFinite(target)) throw new TypeError("ridge-target-invalid");
  return regress(rows, targets, lambda, true);
}

function regress(rows, targets, lambda, penalizeIntercept) {
  const dimension = rows[0].length, vector = Array(dimension).fill(0);
  const matrix = Array.from({ length:dimension }, (_,i) => {
    const row = Array(dimension).fill(0);
    if (penalizeIntercept) row[i] = lambda;
    return row;
  });
  rows.forEach((row, sample) => {
    for (let left = 0; left < dimension; left += 1) {
      vector[left] += row[left] * targets[sample];
      for (let right = 0; right < dimension; right += 1) matrix[left][right] += row[left] * row[right];
    }
  });
  if (!penalizeIntercept) for (let i = 1; i < dimension; i++) matrix[i][i] += lambda;
  if (!vector.every(Number.isFinite) || matrix.some(row => !row.every(Number.isFinite)))
    throw new RangeError("ridge-nonfinite-moment");
  const coefficients = solve(matrix, vector, !penalizeIntercept);
  if (!coefficients.every(Number.isFinite)) throw new RangeError("ridge-nonfinite-coefficient");
  return Object.freeze(coefficients);
}

export function fitDeterministicRidge({ samples, lambda = 1 } = {}) {
  if (!Array.isArray(samples) || samples.length < 2 || !admissible(lambda) || Number(lambda) <= 0) throw new TypeError("ridge-fit-input-invalid");
  const width = samples[0]?.features?.length;
  if (!Number.isInteger(width) || width < 1 || samples.includes(undefined) ||
      samples.some(sample => !Array.isArray(sample?.features) || sample.features.length !== width ||
        sample.features.includes(undefined) || sample.features.some(value => !admissible(value)) ||
        !admissible(sample.target))) {
    throw new TypeError("ridge-sample-invalid");
  }
  const centers = Array.from({ length: width }, (_, column) => mean(samples.map(({ features }) => finite(features[column], "feature"))));
  const scales = Array.from({ length: width }, (_, column) => deviation(samples.map(({ features }) => Number(features[column]))) || 1);
  if (!centers.every(Number.isFinite) || !scales.every(Number.isFinite)) {
    throw new RangeError("ridge-nonfinite-moment");
  }
  const rows = samples.map(({ features }) => [1, ...features.map((value, column) => (Number(value) - centers[column]) / scales[column])]);
  const coefficients = regress(rows, samples.map(s => Number(s.target)), Number(lambda), false);
  return Object.freeze({ type: "DeterministicRidgeModel", version: 1, width, lambda: Number(lambda), centers: Object.freeze(centers), scales: Object.freeze(scales), coefficients: Object.freeze(coefficients), effect: "model-only" });
}

export function predictDeterministicRidge(model, features) {
  if (model?.type !== "DeterministicRidgeModel" || !Array.isArray(features) || features.length !== model.width ||
      features.includes(undefined) || features.some(value => !admissible(value))) {
    throw new TypeError("ridge-prediction-input-invalid");
  }
  return model.coefficients[0] + features.reduce((sum, value, index) => sum + model.coefficients[index + 1] * ((Number(value) - model.centers[index]) / model.scales[index]), 0);
}
