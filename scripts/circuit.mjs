const featureValues = (measurement) => Object.values(measurement.features);
const logReturn = (values, from, to) => Math.log(values[to] / values[from]);
const REQUIRED = Object.freeze(["assayAgentSectionDescent", "assayCausalPanel", "measureCausalPatchNovelty", "measureCorrelationGraph", "fitDeterministicRidge", "predictDeterministicRidge", "allocateMandatePortfolio", "selectModelCandidate", "formPurgedWalkForwardFolds", "measureReturnRiskFeatures", "measureTechnicalAnalysisFeatures", "measureSheafLaplacian", "simulateEventDrivenExecution"]);

function marketSeries(barsBySymbol) {
  return Object.fromEntries(Object.entries(barsBySymbol).map(([symbol, bars]) => [symbol, bars.map((bar) => ({
    at: bar.at, availableAt: bar.availableAt,
    value: bar.close,
    auxiliary: { open: bar.open ?? bar.close, high: bar.high ?? bar.close, low: bar.low ?? bar.close, volume: bar.volume ?? 0, reference: bar.vwap ?? bar.close },
  }))]));
}

function prepareFeatures(panelAssay, benchmark, graphWindow, patchSize, providers) {
  const entities = panelAssay.entities, rows = panelAssay.panel;
  const values = Object.fromEntries(entities.map((entity) => [entity, rows.map((row) => row.values[entity].value)]));
  const volumes = Object.fromEntries(entities.map((entity) => [entity, rows.map((row) => row.values[entity].auxiliary.volume)]));
  const references = Object.fromEntries(entities.map((entity) => [entity, rows.map((row) => row.values[entity].auxiliary.reference)]));
  const opens = Object.fromEntries(entities.map((entity) => [entity, rows.map((row) => row.values[entity].auxiliary.open)]));
  const highs = Object.fromEntries(entities.map((entity) => [entity, rows.map((row) => row.values[entity].auxiliary.high)]));
  const lows = Object.fromEntries(entities.map((entity) => [entity, rows.map((row) => row.values[entity].auxiliary.low)]));
  const cache = new Map();
  const at = (index, entity, variant) => {
    const key = `${index}:${entity}:${variant}`;
    if (cache.has(key)) return cache.get(key);
    const basic = featureValues(providers.measureReturnRiskFeatures({ entityValues: values[entity].slice(0, index + 1), benchmarkValues: values[benchmark].slice(0, index + 1), volumes: volumes[entity].slice(0, index + 1), referenceValues: references[entity].slice(0, index + 1), index }));
    if (variant === "baseline") { cache.set(key, basic); return basic; }
    const technical = featureValues(providers.measureTechnicalAnalysisFeatures({ closes: values[entity].slice(0, index + 1), highs: highs[entity].slice(0, index + 1), lows: lows[entity].slice(0, index + 1), volumes: volumes[entity].slice(0, index + 1), index }));
    if (variant === "technical") { const result = [...basic, ...technical]; cache.set(key, result); return result; }
    const start = Math.max(1, index - graphWindow + 1);
    const histories = Object.fromEntries(entities.map((name) => [name, Array.from({ length: index - start + 1 }, (_, offset) => logReturn(values[name], start + offset - 1, start + offset))]));
    // Signed transport is a separately evaluated challenger, not a silent
    // reinterpretation of the incumbent positive-correlation graph model.
    const graph = providers.measureCorrelationGraph({
      returnsByEntity: histories,
      positiveOnly: variant !== "obsmetrologiaSigned",
    });
    const sections = Object.fromEntries(entities.map((name) => [name, logReturn(values[name], index - 20, index)]));
    const laplacian = providers.measureSheafLaplacian({ sections, edges: graph.edges });
    const tokens = Array.from({ length: index }, (_, cursor) => {
      const movement = logReturn(values[benchmark], cursor, cursor + 1);
      return movement > 0.002 ? "positive" : movement < -0.002 ? "negative" : "flat";
    });
    const novelty = providers.measureCausalPatchNovelty({ tokens, patchSize });
    const enriched = [...basic, ...technical, laplacian.measurement[entity].laplacianResidual, laplacian.measurement[entity].degree, novelty.novelty, novelty.empiricalFrequency];
    cache.set(key, enriched); return enriched;
  };
  return Object.freeze({ at, values, opens, volumes, coordinates: rows.map(row => row.at) });
}

function sectionAdjustment(agentForecasts, entity, predictedAt, horizonDays, providers) {
  // Only forecasts of the same payoff and horizon can modify this model's
  // score. A long-term bearish thesis does not refute a short-term bullish
  // forecast. Retain the evidence identities through the SignCell assay.
  const sections = agentForecasts.filter((section) => section.symbol === entity &&
      Number(section.horizonDays) === horizonDays &&
      Date.parse(section.observedAt) <= Date.parse(predictedAt))
    .map((section) => ({
      provider: section.provider, coordinate: `${entity}:${horizonDays}`,
      value: section.expectedExcessReturn, confidence: section.confidence,
      evidenceReferences: section.evidenceReferences ?? [], observedAt: section.observedAt,
    }));
  if (sections.length < 2) return Object.freeze({ multiplier: 1, uncertainty: 0, assay: null });
  const assay = providers.assayAgentSectionDescent({ sections });
  return Object.freeze({ multiplier: assay.confidenceMultiplier * (assay.contradictionHeld ? 0.5 : 1), uncertainty: assay.disagreementEnergy, assay });
}

function evaluateVariant({ variant, folds, features, investable, benchmark, agentForecasts, ridge, mandate, horizon, execution, initialCapital, providers }) {
  const periods = [];

  for (const fold of folds.folds) {
    const samples = [];
    for (let origin = Math.max(60, fold.trainStart); origin < fold.trainEnd; origin += 1) for (const entity of investable) {
      samples.push({ features: features.at(origin, entity, variant), target: logReturn(features.opens[entity], origin + 1, origin + horizon + 1) - logReturn(features.opens[benchmark], origin + 1, origin + horizon + 1) });
    }
    const model = providers.fitDeterministicRidge({ samples, lambda: ridge }), scores = {}, uncertainty = {}, sectionAssays = {};
    for (const entity of investable) {
      const adjustment = sectionAdjustment(agentForecasts, entity, fold.predictedAt, horizon, providers);
      scores[entity] = providers.predictDeterministicRidge(model, features.at(fold.prediction, entity, variant)) * adjustment.multiplier;
      uncertainty[entity] = adjustment.uncertainty;
      if (adjustment.assay) sectionAssays[entity] = adjustment.assay;
    }
    // Decide after the last complete bar. Price the first possible fill
    // at the next open, using only previous volume as a capacity estimate.
    const entry = fold.prediction + 1, exit = fold.outcome + 1;
    const change = name => features.opens[name][exit] / features.opens[name][entry] - 1;
    periods.push({
      at: fold.predictedAt, fillAt: features.coordinates[entry], outcomeAt: features.coordinates[exit],
      allocate: currentWeights => providers.allocateMandatePortfolio({ scores, uncertainty, currentWeights, mandate }).weights,
      benchmarkReturn: change(benchmark),
      realizedReturns: Object.fromEntries(investable.map(name => [name, change(name)])),
      market: Object.fromEntries(investable.map(name => [name, {
        price: features.opens[name][entry], volume: features.volumes[name][fold.prediction],
      }])),
    });
  }
  const validationCount = folds.validation.length;
  return Object.freeze({
    periods: Object.freeze(periods),
    validation: providers.simulateEventDrivenExecution({ periods: periods.slice(0, validationCount), initialCapital, execution, periodsPerYear: 252 / horizon }),
    holdout: providers.simulateEventDrivenExecution({ periods: periods.slice(validationCount), initialCapital, execution, periodsPerYear: 252 / horizon }),
    full: providers.simulateEventDrivenExecution({ periods, initialCapital, execution, periodsPerYear: 252 / horizon }),
  });
}

export function createCausalPortfolioLearningCircuit({ recordResult, providers }) {
  if (typeof recordResult !== "function" || !providers || REQUIRED.some((name) => typeof providers[name] !== "function")) throw new TypeError("explicit-child-providers-and-independent-recorder-required");
  return async function run({ barsBySymbol, benchmark = "SPY", asOf, agentForecasts = [], currentWeights = {}, mandate, config = {} } = {}) {
    if (!mandate || mandate.type !== "PortfolioAllocationMandate") throw new TypeError("allocation-mandate-required");
    const panel = providers.assayCausalPanel({ seriesByEntity: marketSeries(barsBySymbol), asOf, minimumEntities: 3, minimumObservations: 180 });
    if (!panel.complete || panel.panel.some(row => Object.values(row.values).some(v => v.availableAt > row.at)))
      throw new TypeError('historical-panel-incomplete-or-late');
    if (!panel.entities.includes(benchmark)) throw new TypeError("benchmark-absent");
    const horizon = Number(config.horizon ?? 5), investable = panel.entities.filter((entity) => entity !== benchmark);
    const folds = providers.formPurgedWalkForwardFolds({ coordinates: panel.panel.slice(0, -1).map(({ at }) => at), warmup: Number(config.warmup ?? 252), horizon, cadence: Number(config.cadence ?? horizon), trainingWindow: Number(config.trainingWindow ?? 504), validationFraction: Number(config.validationFraction ?? 0.5) });
    const features = prepareFeatures(panel, benchmark, Number(config.graphWindow ?? 60), Number(config.patchSize ?? 5), providers);
    const common = { folds, features, investable, benchmark, agentForecasts, ridge: Number(config.ridge ?? 1), mandate, horizon, initialCapital: Number(config.initialCapital ?? 100_000), execution: Object.freeze({ spreadBps: Number(config.spreadBps ?? 4), impactBpsAtFullParticipation: Number(config.impactBpsAtFullParticipation ?? 25), maximumParticipationRate: Number(config.maximumParticipationRate ?? 0.1), latencyFractionOfBar: Number(config.latencyFractionOfBar ?? 0.1), minimumOrderNotional: Number(config.minimumOrderNotional ?? 1) }), providers };
    if (config.compareSignedTransport !== undefined && typeof config.compareSignedTransport !== "boolean")
      throw new TypeError("compare-signed-transport-boolean-required");
    const variants = Object.freeze({
      baseline: evaluateVariant({ ...common, variant: "baseline" }),
      technical: evaluateVariant({ ...common, variant: "technical" }),
      obsmetrologiaTechnical: evaluateVariant({ ...common, variant: "obsmetrologiaTechnical" }),
      ...(config.compareSignedTransport === true
        ? { obsmetrologiaSigned: evaluateVariant({ ...common, variant: "obsmetrologiaSigned" }) } : {}),
    });
    const tournament = providers.selectModelCandidate({
      candidates: [
        { id: "urn:model-candidate:return-risk-baseline", authorActor: "urn:ame:return-risk-feature-measurement-service", validation: variants.baseline.validation.metrics, holdout: variants.baseline.holdout.metrics },
        { id: "urn:model-candidate:technical-analysis", authorActor: "urn:ame:technical-analysis-feature-measurement-service", validation: variants.technical.validation.metrics, holdout: variants.technical.holdout.metrics },
        { id: "urn:model-candidate:obsmetrologia-technical", authorActor: "urn:ame:sheaf-laplacian-measurement-service", validation: variants.obsmetrologiaTechnical.validation.metrics, holdout: variants.obsmetrologiaTechnical.holdout.metrics },
        ...(variants.obsmetrologiaSigned ? [{
          id: "urn:model-candidate:obsmetrologia-signed-transport",
          authorActor: "urn:ame:signed-rank-one-graph-transport",
          validation: variants.obsmetrologiaSigned.validation.metrics,
          holdout: variants.obsmetrologiaSigned.holdout.metrics,
        }] : []),
      ],
      policy: { metric: "informationRatio", direction: "maximize", maximumHoldoutDrawdown: Number(config.maximumHoldoutDrawdown ?? mandate.maximumDrawdown ?? 1) },
    });
    const reasons = [];
    if (!tournament.selectionPolicySatisfied) reasons.push('failed-selection-policy');
    if (Date.parse(asOf) - Date.parse(panel.panel.at(-1).at) > 4 * 86400000) reasons.push('stale-panel');
    // A research run is never a promotion. Prospective orders use the
    // independently recorded experiment, current book and authority.
    const currentDecision = { action: 'abstain', reasons: [...reasons, 'historical-evaluation-only'] };
    const result = Object.freeze({
      type: "InstitutionalCausalPortfolioLearningResult",
      version: 1,
      asOf: panel.asOf,
      benchmark,
      entities: panel.entities,
      panelAssay: Object.freeze({ complete: panel.complete, observations: panel.panel.length }),
      folds: Object.freeze({ purge: folds.purge, count: folds.folds.length, validationCount: folds.validation.length, holdoutCount: folds.holdout.length }),
      tournament,
      evaluations: Object.freeze(Object.fromEntries(Object.entries(variants).map(([name, value]) => [name, Object.freeze({ validation: value.validation.metrics, holdout: value.holdout.metrics, full: value.full.metrics })]))),
      executionModel: common.execution,
      currentDecision,
      claims: Object.freeze({
        artificialIntelligenceTradingCircuit: agentForecasts.length > 0,
        technicalAnalysisTournamented: true,
        signedRankOneTransportEvaluated: Boolean(variants.obsmetrologiaSigned),
        signedRankOneTransportHoldoutBetterThanUnsigned: variants.obsmetrologiaSigned
          ? variants.obsmetrologiaSigned.holdout.metrics.informationRatio >
            variants.obsmetrologiaTechnical.holdout.metrics.informationRatio : null,
        alphaEstablished: false, profitabilityEstablished: false, liveReadinessEstablished: false,
        obsmetrologiaIncrementalEdgeObserved: variants.obsmetrologiaTechnical.holdout.metrics.informationRatio >
          variants.technical.holdout.metrics.informationRatio,
      }),
      effect: "model-evaluation-only",
    });
    const receipt = await recordResult({ type: "institutional-causal-portfolio-learning-completed", value: result, recordedAt: panel.asOf });
    if (!receipt?.id && !receipt?.graph && !receipt?.recordReceipt) throw new TypeError("independent-result-record-receipt-required");
    return Object.freeze({ ...result, independentRecordReceipt: receipt });
  };
}
