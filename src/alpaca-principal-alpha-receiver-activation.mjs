import { closeSync, constants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { semanticId } from "@red-cup-engineering/relation-model-notation-runtime";
import { encodeRelationalValue } from "@red-cup-engineering/relation-model-notation-runtime/relational-value";

import { admitEnterpriseInstall, revalidateEnterpriseInstall } from "../lib/management/skills/enforcing-mesh-scope/scripts/mesh-scope.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXPECTED_ROOT = "/home/emsenn/info/lib/emsenn/services/561-group/services/rsc-quiescent";
const ADMITTED_PARENT = `${EXPECTED_ROOT}/services`;
const NODE_ID = "alpaca-principal-alpha-commercial-border";
const TARGET = `${ADMITTED_PARENT}/${NODE_ID}`;
const PRIVATE_ROOT = `${EXPECTED_ROOT}/data/platform-node-admission`;
const WORKING_ROOT = `${PRIVATE_ROOT}/working`;
const WITNESS_JOURNAL_ROOT = `${PRIVATE_ROOT}/witnessJournal`;
const ALLOCATION = "urn:emsenn:allocation:alpaca-principal-alpha-first-formation-tranche-2026-07-22";
const CUSTOMER = "urn:ame:leader-movement-team";
const AUTHORIZATION_ADMISSION = "ni:///sha-256;DlbN2m9ZEZHPoXbMaYU-Qtvmhn9DsbE4Fqo4jAbgu5c";
const AUTHORIZATION_EVIDENCE = "ni:///sha-256;TEpVg6HXoWeoZott5N0dNrTPCI8XX-AnsymC_0cknqQ";
const PNI_LAW = "ni:///sha-256;fqCupKTkPu7Yta0UwcvyqaPAhfciGh2fZ6LXVVcXPhc";

const digest = (value) => { const relational = encodeRelationalValue(value); return semanticId(["ascribe", relational.type, relational.term]); };
const same = (left, right) => digest(left) === digest(right);
const freeze = (value) => { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
function binding() { return { allocationId: ALLOCATION, customer: CUSTOMER, maximumInductions: 1, nodeId: NODE_ID, receiverActor: "urn:ame:rsc-quiescent", receiverParent: ADMITTED_PARENT, receiverContract: "ni:///sha-256;jEu9l81AnYaHH2bIOWT0ORsl-o5Imd7njissVLvh7eA", ceilings: { maximumFiles: 16, maximumBytes: 524288, maximumRuntimeMs: 120000 }, customerContract: "ni:///sha-256;rB9Jatbu_K326aJmC5PW02De1qABYsL5sHjKjip07iE", considerationAdmission: "ni:///sha-256;fpi7Q1Ff7K6bczgSUF6EF1V1wrgwJJ5NcBFNT_7_GRA", publicationAdmission: "ni:///sha-256;dECQIFgIbKIym7Ivcqm66TtAQK0fbkK9b96cDBjrSj8" }; }
const identify = (body) => ({ id: digest(body), ...body });
export function expectedAlpacaPrincipalAlphaAuthorizationAdmission() {
  const exact = binding();
  return identify({ type: "PlatformNodeProductionAuthorizationAdmission", admitter: "urn:ame:platform-node-inducer", disposition: "admit-authoritative-configuration-evidence", trustBoundary: "pni-owned-local-configuration-admission", cryptographicSignaturesVerified: false, configuration: "platform-node-induction-offerings-pni-001", authoritativeSources: { boardDecision: { authority: "urn:ame:board-of-directors", provenance: "pni-local-config-admitted-board-record", evidence: "ni:///sha-256;R_Xnx71iqa3VYsPF7rRYhugmcWOMTJR-ayuk5peHi9k" }, leaderDecision: { authority: "urn:ame:leader", provenance: "pni-local-config-admitted-leader-record", evidence: "ni:///sha-256;tDvQj-xVUzZD68VFKfpS-mIdo0lEo_K9hiV2s84E5Kw" }, considerationAdmission: { authority: "urn:ame:board-of-directors", provenance: "pni-local-config-admitted-consideration-record", evidence: "ni:///sha-256;fpi7Q1Ff7K6bczgSUF6EF1V1wrgwJJ5NcBFNT_7_GRA" }, publicationAdmission: { authority: "urn:ame:board-of-directors", provenance: "pni-local-config-admitted-publication-record", evidence: "ni:///sha-256;dECQIFgIbKIym7Ivcqm66TtAQK0fbkK9b96cDBjrSj8" } }, authorizationEvidenceDigest: AUTHORIZATION_EVIDENCE, binding: exact });
}
function sync(path) { const fd = openSync(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0)); try { fsyncSync(fd); } finally { closeSync(fd); } }
function privateDirectory(path) { if (!existsSync(path)) return false; const stat = lstatSync(path), uid = typeof process.getuid === "function" ? process.getuid() : stat.uid; return stat.isDirectory() && !stat.isSymbolicLink() && realpathSync(path) === resolve(path) && stat.uid === uid && (stat.mode & 0o077) === 0; }
function ensurePrivate(path) { if (!existsSync(path)) { mkdirSync(path, { mode: 0o700 }); sync(dirname(path)); } if (!privateDirectory(path)) throw new TypeError(`RSC activation root is not owner-private: ${path}`); }
function ensureRoots() {
  for (const path of [`${EXPECTED_ROOT}/data`, PRIVATE_ROOT, WORKING_ROOT, WITNESS_JOURNAL_ROOT]) ensurePrivate(path);
  if (statSync(WORKING_ROOT).dev !== statSync(ADMITTED_PARENT).dev || statSync(WITNESS_JOURNAL_ROOT).dev !== statSync(ADMITTED_PARENT).dev) throw new TypeError("RSC activation roots and target parent must share one device");
  revalidateEnterpriseInstall(admitEnterpriseInstall({ authorityRoot: "/home/emsenn/info", sourceEnterprise: WORKING_ROOT, targetNode: WITNESS_JOURNAL_ROOT, installer: "codex", operation: "install", mode: "apply" }));
}
export function assayAlpacaPrincipalAlphaReceiverActivation(admission) {
  throw new TypeError("Alpaca customer-specific receiver allocation retired after Leader product-class correction");
  /* c8 ignore next 6 -- preserved unreachable assay documents the retired exact admission */
  if (ROOT !== EXPECTED_ROOT) throw new TypeError("RSC receiver carrier changed");
  const expected = expectedAlpacaPrincipalAlphaAuthorizationAdmission();
  if (expected.id !== AUTHORIZATION_ADMISSION || admission?.id !== AUTHORIZATION_ADMISSION || !same(admission, expected)) throw new TypeError("RSC receiver activation requires exact Alpaca formation admission");
  if (existsSync(TARGET)) throw new TypeError("Alpaca Principal Alpha target must be absent at activation");
  return freeze({ type: "RscPlatformNodeAdmissionReceiverActivationAssay", version: 1, disposition: "admissible-if-private-roots-settle", allocationId: ALLOCATION, authorizationAdmission: AUTHORIZATION_ADMISSION, authorizationEvidenceDigest: AUTHORIZATION_EVIDENCE, target: TARGET, workingRoot: WORKING_ROOT, witnessJournalRoot: WITNESS_JOURNAL_ROOT, externalNetwork: false, credentials: false, externalSettlement: false });
}
export function activateAlpacaPrincipalAlphaReceiver(admission) {
  assayAlpacaPrincipalAlphaReceiverActivation(admission); ensureRoots();
  return freeze({ type: "RscPlatformNodeAdmissionReceiverConfiguration", version: 1, enabled: true, actor: "urn:ame:rsc-quiescent", admittedProvider: "urn:ame:platform-node-inducer", admittedProviderLaw: PNI_LAW, contract: "ni:///sha-256;jEu9l81AnYaHH2bIOWT0ORsl-o5Imd7njissVLvh7eA", meshAuthorityRoot: "/home/emsenn/info", receiverRoot: EXPECTED_ROOT, admittedParent: ADMITTED_PARENT, allocationId: ALLOCATION, customer: CUSTOMER, nodeId: NODE_ID, authorizationAdmission: AUTHORIZATION_ADMISSION, authorizationEvidenceDigest: AUTHORIZATION_EVIDENCE, workingRoot: WORKING_ROOT, witnessJournal: { agentUrl: "http://127.0.0.1:19764/.well-known/agent-card.json", dataRoot: WITNESS_JOURNAL_ROOT, nodeId: "rsc-quiescent", settlement: "urn:ame:rsc-quiescent", actor: "urn:ame:rsc-quiescent" }, ceilings: { maximumFiles: 16, maximumBytes: 524288, maximumRuntimeMs: 120000 }, publication: { createOnly: true, overwrite: false, externalNetwork: false, credentials: false, externalSettlement: false }, refusal: "one exact Board-and-Leader-authorized Alpaca Principal Alpha formation allocation; every other request is refused" });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(`${JSON.stringify(assayAlpacaPrincipalAlphaReceiverActivation(expectedAlpacaPrincipalAlphaAuthorizationAdmission()))}\n`);
