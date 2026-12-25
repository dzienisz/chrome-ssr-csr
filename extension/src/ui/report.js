/**
 * Report Renderer
 *
 * Turns an analysis result into DOM, for both the popup and the DevTools
 * panel. Two rules it never breaks:
 *
 *  1. Everything is built with createElement/textContent. Analysis results
 *     carry strings lifted out of the inspected page — framework names,
 *     element ids, header values — and the previous renderer interpolated
 *     them into an HTML string that the popup then assigned to innerHTML.
 *     A page could choose its own id. Text nodes end that whole class of bug.
 *  2. No layout decisions live here that the stylesheet could make instead;
 *     theme.css owns appearance so the two surfaces cannot drift apart.
 */

/**
 * Create an element.
 * @param {string} tag
 * Text only, never markup: there is deliberately no `html` option. Nothing
 * this renderer draws comes from anywhere but the analysis result, and that
 * result is full of strings the inspected page chose. An escape hatch nobody
 * used was still one an AMO reviewer had to take on trust.
 *
 * @param {Object} [props] - className, text, attrs, dataset, children
 * @returns {HTMLElement}
 */
function el(tag, props = {}) {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text != null) node.textContent = String(props.text);
  if (props.attrs) {
    for (const [key, value] of Object.entries(props.attrs)) {
      if (value != null) node.setAttribute(key, String(value));
    }
  }
  if (props.dataset) {
    for (const [key, value] of Object.entries(props.dataset)) {
      if (value != null) node.dataset[key] = String(value);
    }
  }
  for (const child of props.children || []) {
    if (child) node.appendChild(child);
  }
  return node;
}

/**
 * Localized label with an English fallback. The renderer is loaded by pages
 * that always ship i18n.js, but it is also unit-tested standalone, so it
 * cannot assume the helper exists.
 *
 * @param {string} key
 * @param {string} fallback
 * @returns {string}
 */
function label(key, fallback, substitutions) {
  return typeof window !== "undefined" && typeof window.t === "function"
    ? window.t(key, fallback, substitutions)
    : fallback;
}

/** @param {number|null|undefined} n */
function num(n) {
  return typeof n === "number" && isFinite(n) ? n.toLocaleString() : "—";
}

/** @param {number|null|undefined} value */
function percent(value) {
  return typeof value === "number" && isFinite(value)
    ? String(Math.round(value * 100))
    : "—";
}

let confidenceTooltipSequence = 0;

function confidenceLevelLabel(level) {
  const labels = {
    high: ["confidenceLevelHigh", "High"],
    medium: ["confidenceLevelMedium", "Medium"],
    low: ["confidenceLevelLow", "Low"],
  };
  const entry = labels[level];
  return entry ? label(entry[0], entry[1]) : "";
}

function historyConfidenceText(result) {
  if (!result || result.assessable === false) return "";
  const level = confidenceLevelLabel(result.confidenceLevel);
  return level ? `${level} · ` : `${result.confidence}% · `;
}

function regionServerChars(region) {
  return region.coveredChars ?? Math.min(region.rawChars, region.renderedChars);
}

function regionServerPct(region) {
  const serverChars = regionServerChars(region);
  return region.renderedChars > 0
    ? Math.max(0, Math.min(100, Math.round((serverChars / region.renderedChars) * 100)))
    : 100;
}

function confidenceDetail(decision) {
  const measurement = decision.measurement;
  const limits = measurement?.bandLimits || {};
  const rules = decision.confidenceLevels || {};
  const coverage = percent(measurement?.value);
  const score = num(decision.confidenceScore);
  let detail;

  switch (decision.confidenceLevelReason) {
    case "no-measurement":
      detail = label(
        "confidenceReasonNoMeasurement",
        `Low — no HTML comparison. Score ${score}.`,
        [score],
      );
      break;
    case "verdict-contradicts-measurement": {
      const band =
        measurement?.band === "csr"
          ? "CSR"
          : measurement?.band === "ssr"
            ? "SSR"
            : "partial";
      detail = label(
        "confidenceReasonContradiction",
        `Low — ${band} coverage (${coverage}%) conflicts with the verdict. Score ${score}.`,
        [band, coverage, score],
      );
      break;
    }
    case "inconclusive-band":
      detail = label(
        "confidenceReasonInconclusive",
        `Low — ${coverage}% is in the inconclusive ${percent(limits.partial)}–${percent(limits.ssr)}% range. Score ${score}.`,
        [coverage, percent(limits.partial), percent(limits.ssr), score],
      );
      break;
    case "few-words":
      if (measurement?.source === "parser-snapshot" || measurement?.measure === "length") {
        detail = label(
          "confidenceReasonFewCharacters",
          `Low — only ${num(measurement.total)} parser-snapshot characters. Score ${score}.`,
          [num(measurement.total), score],
        );
      } else {
        detail = label(
          "confidenceReasonFewWords",
          `Low — only ${num(measurement?.total)} visible words; minimum ${num(rules.minWords)}. Score ${score}.`,
          [num(measurement?.total), num(rules.minWords), score],
        );
      }
      break;
    case "length-only":
      detail = label(
        "confidenceReasonLengthOnly",
        `Medium — the parser snapshot compares text length, not words. Score ${score}.`,
        [score],
      );
      break;
    case "partial-band":
      detail = label(
        "confidenceReasonPartialBand",
        `Medium — ${coverage}% coverage is in the partial ${percent(limits.csr)}–${percent(limits.partial)}% range. Score ${score}.`,
        [coverage, percent(limits.csr), percent(limits.partial), score],
      );
      break;
    case "near-threshold": {
      const threshold = measurement?.band === "csr" ? limits.csr : limits.ssr;
      detail = label(
        "confidenceReasonNearThreshold",
        `Medium — ${coverage}% is near the ${percent(threshold)}% threshold. Score ${score}.`,
        [percent(threshold), coverage, score],
      );
      break;
    }
    case "clear-measurement":
      if (measurement?.band === "csr") {
        detail = label(
          "confidenceReasonClearCsr",
          `High — ${coverage}% coverage is at or below the ${percent(rules.clearCsr)}% CSR cutoff. Score ${score}.`,
          [coverage, percent(rules.clearCsr), score],
        );
      } else {
        detail = label(
          "confidenceReasonClearSsr",
          `High — ${coverage}% coverage is at or above the ${percent(rules.clearSsr)}% SSR cutoff. Score ${score}.`,
          [coverage, percent(rules.clearSsr), score],
        );
      }
      break;
    default:
      detail = "";
  }

  if (!detail) return detail;
  return `${detail} ${label(
    "confidenceQualityDisclaimer",
    "Levels are rules about measurement quality, not a calibrated probability.",
  )}`;
}

/**
 * Explain the recorded decision path using only values carried by the result.
 * @param {Object|null} decision
 * @returns {{id: string, label: string, detail: string}[]}
 */
function describeDecision(decision) {
  if (!decision || !decision.gate) return [];

  const gate = decision.gate;
  const gateLabel = label("decisionPageCheck", "Page check");
  if (!gate.passed) {
    const detail =
      gate.reason === "bot-challenge"
        ? label(
            "decisionGateBotChallenge",
            `A short bot-challenge page was detected; its ${num(gate.visibleChars)} visible characters cannot be assessed.`,
            [num(gate.visibleChars)],
          )
        : label(
            "decisionGateTooLittle",
            `Only ${num(gate.visibleChars)} visible characters were available, so the page could not be assessed.`,
            [num(gate.visibleChars)],
          );
    return [{ id: "gate", label: gateLabel, detail }];
  }

  const steps = [
    {
      id: "gate",
      label: gateLabel,
      detail: label(
        "decisionGatePassed",
        `Passed: ${num(gate.visibleChars)} characters of visible text.`,
        [num(gate.visibleChars)],
      ),
    },
  ];
  const measurement = decision.measurement;

  if (!measurement) {
    steps.push({
      id: "measurement",
      label: label("decisionMeasurement", "Measurement"),
      detail: label(
        "decisionNoMeasurement",
        "The page HTML could not be fetched again, so nothing was measured.",
      ),
    });
  } else if (measurement.source === "fetch") {
    const coverage = percent(measurement.value);
    const detail = label(
      "decisionFetchMeasurement",
      `${num(measurement.matched)} of ${num(measurement.total)} visible words (${coverage}%) were in the HTML the server sent.`,
      [num(measurement.matched), num(measurement.total), coverage],
    );
    const hiddenWords =
      measurement.hiddenWordCount > 0
        ? label(
            "decisionHiddenWords",
            `${num(measurement.hiddenWordCount)} words in hidden elements were not counted.`,
            [num(measurement.hiddenWordCount)],
          )
        : null;
    steps.push({
      id: "measurement",
      label: label("decisionMeasurement", "Measurement"),
      detail: hiddenWords ? `${detail} ${hiddenWords}` : detail,
    });
  } else {
    const why =
      measurement.snapshotReason === "title"
        ? label(
            "decisionSnapshotTitle",
            "The second HTML copy had a different title, so it was treated as a different page.",
          )
        : measurement.snapshotReason === "no-shared-words"
          ? label(
              "decisionSnapshotNoWords",
              "The second HTML copy shared no words with the page on screen, so it was treated as a different document.",
            )
          : label(
              "decisionSnapshotRefused",
              "The site refused a second copy of its HTML.",
            );
    steps.push({
      id: "measurement",
      label: label("decisionMeasurement", "Measurement"),
      detail: `${label(
        "decisionSnapshotMeasurement",
        `${num(measurement.matched)} of ${num(measurement.total)} characters were on the page when the HTML finished parsing.`,
        [num(measurement.matched), num(measurement.total)],
      )} ${why}`,
    });
  }

  const limits = measurement?.bandLimits || {};
  let ruleDetail;
  if (!measurement) {
    ruleDetail = label(
      "decisionBandUnavailable",
      "No content-comparison rule could be applied.",
    );
  } else {
    switch (measurement.band) {
      case "csr": {
        const pointValue = num(measurement.points?.value);
        const limit = percent(limits.csr);
        ruleDetail = label(
          "decisionBandCsr",
          `Under ${limit}% → client-rendered evidence: CSR +${pointValue}.`,
          [limit, pointValue],
        );
        break;
      }
      case "partial": {
        const lower = percent(limits.csr);
        const upper = percent(limits.partial);
        const pointValue = num(measurement.points?.value);
        ruleDetail = label(
          "decisionBandPartial",
          `${lower}–${upper}% → partly client-rendered: CSR +${pointValue}.`,
          [lower, upper, pointValue],
        );
        break;
      }
      case "neutral": {
        const lower = percent(limits.partial);
        const upper = percent(limits.ssr);
        ruleDetail = label(
          "decisionBandNeutral",
          `${lower}–${upper}% → inconclusive, no points either way.`,
          [lower, upper],
        );
        break;
      }
      case "ssr": {
        const limit = percent(limits.ssr);
        const pointValue = num(measurement.points?.value);
        ruleDetail = label(
          "decisionBandSsr",
          `Over ${limit}% → server-rendered evidence: SSR +${pointValue}.`,
          [limit, pointValue],
        );
        break;
      }
      case "short":
        ruleDetail = label(
          "decisionBandShort",
          "Too little text for the comparison to count.",
        );
        break;
      default:
        ruleDetail = label(
          "decisionBandUnknown",
          "No comparison band was recorded.",
        );
    }
  }
  if (decision.cap) {
    ruleDetail += ` ${label(
      "decisionCap",
      `Server-side signals read after JavaScript were capped from ${num(decision.cap.from)} to ${num(decision.cap.to)}.`,
      [num(decision.cap.from), num(decision.cap.to)],
    )}`;
  }
  steps.push({
    id: "rule",
    label: label("decisionRule", "Comparison rule"),
    detail: ruleDetail,
  });

  const score = decision.score || {};
  steps.push({
    id: "score",
    label: label("decisionScore", "Score"),
    detail: label(
      "decisionScoreDetail",
      `SSR ${num(score.ssr)} vs CSR ${num(score.csr)} → ${num(score.ssrPercentage)}% SSR · hybrid score ${num(score.hybridScore)}.`,
      [
        num(score.ssr),
        num(score.csr),
        num(score.ssrPercentage),
        num(score.hybridScore),
      ],
    ),
  });

  const share = num(score.ssrPercentage);
  const threshold = decision.threshold;
  let verdictDetail;
  switch (decision.rule) {
    case "strongHybrid": {
      const minimum = num(threshold);
      verdictDetail = label(
        "decisionVerdictStrongHybrid",
        `Hybrid score ≥ ${minimum} (island/partial-hydration markers) → Hybrid, regardless of the measurement.`,
        [minimum],
      );
      break;
    }
    case "balancedHybrid": {
      const minimum = num(threshold?.min);
      const maximum = num(threshold?.max);
      verdictDetail = label(
        "decisionVerdictBalancedHybrid",
        `SSR share ${share}% with SSR ${num(score.ssr)} and CSR ${num(score.csr)} fell in the ${minimum}–${maximum}% hybrid band → Hybrid.`,
        [share, num(score.ssr), num(score.csr), minimum, maximum],
      );
      break;
    }
    case "ssr":
      verdictDetail = label(
        "decisionVerdictSsr",
        `SSR share ${share}% ≥ ${num(threshold)}% → Server-Side Rendered (SSR).`,
        [share, num(threshold)],
      );
      break;
    case "csr":
      verdictDetail = label(
        "decisionVerdictCsr",
        `SSR share ${share}% ≤ ${num(threshold)}% → Client-Side Rendered (CSR).`,
        [share, num(threshold)],
      );
      break;
    case "likelySsr":
      verdictDetail = label(
        "decisionVerdictLikelySsr",
        `SSR share ${share}% ≥ ${num(threshold)}% → Likely SSR with Hydration.`,
        [share, num(threshold)],
      );
      break;
    case "likelyCsr":
      verdictDetail = label(
        "decisionVerdictLikelyCsr",
        `SSR share ${share}% ≤ ${num(threshold)}% → Likely CSR/SPA.`,
        [share, num(threshold)],
      );
      break;
    default:
      verdictDetail = label(
        "decisionVerdictMixed",
        "No classification threshold matched → Hybrid/Mixed Rendering.",
      );
  }
  if (decision.downgraded) {
    verdictDetail += ` ${label(
      "decisionDowngraded",
      `Without a comparison, the definitive verdict was downgraded to Likely and confidence was capped at ${num(decision.confidenceCap)}%.`,
      [num(decision.confidenceCap)],
    )}`;
  }
  steps.push({
    id: "verdict",
    label: label("decisionVerdict", "Verdict"),
    detail: verdictDetail,
  });
  if (decision.confidenceLevel && decision.confidenceLevelReason) {
    steps.push({
      id: "confidence",
      label: label("decisionConfidence", "Confidence"),
      detail: confidenceDetail(decision),
    });
  }
  steps.push({
    id: "algorithm",
    label: label("decisionAlgorithm", "Algorithm"),
    detail: label(
      "decisionFooter",
      `Algorithm v${num(decision.algorithmVersion)} · every signal is in the Evidence section`,
      [num(decision.algorithmVersion)],
    ),
  });

  return steps;
}

/** @param {number|null|undefined} ms */
function ms(value) {
  return typeof value === "number" && isFinite(value) ? `${Math.round(value)} ms` : "—";
}

/**
 * Which of the three verdict families a render type belongs to. The popup
 * badge, the hero tint and the history list all key off this, so the mapping
 * lives in exactly one place.
 *
 * @param {string} renderType
 * @returns {"ssr"|"csr"|"hybrid"|"unknown"}
 */
function verdictKind(renderType) {
  if (!renderType) return "unknown";
  if (/hybrid|mixed|islands/i.test(renderType)) return "hybrid";
  if (/ssr|server/i.test(renderType)) return "ssr";
  if (/csr|client/i.test(renderType)) return "csr";
  return "unknown";
}

function verdictMeaning(renderType) {
  const meanings = /^Likely\b/i.test(renderType)
    ? {
        ssr: [
          "verdictMeaningLikelySsr",
          "Most signals suggest the server sent this page's text ready to read, with JavaScript taking over afterwards.",
        ],
        csr: [
          "verdictMeaningLikelyCsr",
          "Most signals suggest JavaScript built most of this page's text in the browser.",
        ],
      }
    : {
        ssr: [
          "verdictMeaningSsr",
          "The server sent this page's text ready to read. Visitors and search engines see it before any JavaScript runs.",
        ],
        csr: [
          "verdictMeaningCsr",
          "The server sent a mostly empty page and JavaScript built the text in the browser. Crawlers that don't run JavaScript may see little content.",
        ],
        hybrid: [
          "verdictMeaningHybrid",
          "The server sent the main text, and JavaScript takes over or adds some parts in the browser.",
        ],
      };
  const messages = meanings[verdictKind(renderType)];

  return messages ? label(messages[0], messages[1]) : "";
}

/** Three-letter badge text for the toolbar icon and the hero. */
function verdictBadge(renderType) {
  if (renderType === "Cannot assess") return "?";
  return { ssr: "SSR", csr: "CSR", hybrid: "MIX", unknown: "" }[
    verdictKind(renderType)
  ];
}

/**
 * The hero: verdict, confidence dial, where it was rendered, and the
 * server/client split of the visible text.
 *
 * @param {Object} result
 * @returns {HTMLElement}
 */
function renderVerdict(result) {
  const assessable = result.assessable !== false;
  const renderType = assessable ? result.renderType : "Cannot assess";
  const kind = verdictKind(renderType);
  const confidence = Math.round(result.confidence || 0);
  const confidenceLevel = ["high", "medium", "low"].includes(result.confidenceLevel)
    ? result.confidenceLevel
    : null;
  const confidenceText = confidenceLevel
    ? confidenceLevelLabel(confidenceLevel)
    : `${confidence}`;
  const confidenceTooltip = label(
    "confidenceTooltip",
    "How clearly the page text could be measured.",
  );
  const confidenceTooltipId = confidenceLevel
    ? `confidence-tooltip-${++confidenceTooltipSequence}`
    : null;
  const color = { ssr: "var(--ssr)", csr: "var(--csr)", hybrid: "var(--hybrid)" }[kind] ||
    "var(--neutral)";

  const dialWrap = assessable
    ? (() => {
        const dial = el("div", {
          className: "dial",
          attrs: {
            role: "img",
            tabindex: confidenceLevel ? 0 : null,
            "aria-describedby": confidenceTooltipId,
            "aria-label": confidenceLevel
              ? `${confidenceText} ${label("confidence", "confidence")}. ${confidenceTooltip}`
              : `${confidence}% ${label("confidence", "confidence")}`,
          },
          dataset: { level: confidenceLevel },
          children: [el("span", { className: "dial-value", text: confidenceText })],
        });
        dial.style.setProperty("--value", confidenceLevel ? "100" : String(confidence));
        if (!confidenceLevel) dial.style.setProperty("--dial-color", color);

        return el("div", {
          className: confidenceLevel ? "dial-wrap dial-wrap--level" : "dial-wrap",
          children: [
            dial,
            confidenceLevel
              ? el("span", {
                  className: "dial-tooltip",
                  attrs: { id: confidenceTooltipId, role: "tooltip" },
                  text: confidenceTooltip,
                })
              : null,
            el("div", {
              className: "dial-caption",
              text: label("confidence", "confidence"),
            }),
          ],
        });
      })()
    : null;

  const gateSignal = assessable
    ? null
    : result.signals?.find((signal) =>
        ["gate.botChallenge", "gate.tooLittleText"].includes(signal.id),
      );
  const reason =
    gateSignal?.detail ||
    (result.unassessableReason === "bot-challenge"
      ? "The page appears to be a bot check, not the site."
      : "There is too little visible text to tell how this page was built.");
  const meaning = assessable ? verdictMeaning(renderType) : "";

  const body = el("div", {
    className: "verdict-body",
    children: [
      el("div", { className: "verdict-kind", text: verdictBadge(renderType) }),
      el("div", { className: "verdict-label", text: renderType }),
      meaning ? el("div", { className: "verdict-meaning", text: meaning }) : null,
      !assessable
        ? el("div", { className: "verdict-reason", text: reason })
        : null,
      assessable && result.renderOrigin
        ? el("div", {
            className: "verdict-origin",
            children: [
              el("strong", { text: result.renderOrigin.label }),
              document.createTextNode(` — ${result.renderOrigin.detail}`),
            ],
          })
        : null,
    ],
  });

  // The hero stacks: a row of verdict + dial, then the split bar underneath.
  // They are separate rows rather than siblings of one flex container, so the
  // bar cannot compete with the text for horizontal space.
  const hero = el("section", {
    className: "verdict",
    dataset: { kind },
    attrs: { "aria-live": "polite" },
    children: [el("div", { className: "verdict-main", children: [body, dialWrap] })],
  });

  const diff = result.detailedInfo && result.detailedInfo.domDiff;
  if (
    assessable &&
    diff &&
    diff.available &&
    diff.serverChars + diff.clientChars > 0
  ) {
    hero.appendChild(renderSplit(diff));
  }

  return hero;
}

/**
 * The one visual that answers "how much of this page came from the server?".
 * @param {Object} diff - detailedInfo.domDiff
 */
function renderSplit(diff) {
  const serverPct = Math.max(0, Math.min(100, diff.serverSharePct));
  const server = el("div", { className: "split-server" });
  const client = el("div", { className: "split-client" });
  server.style.width = `${serverPct}%`;
  client.style.width = `${100 - serverPct}%`;

  return el("div", {
    className: "split",
    children: [
      el("div", {
        className: "split-track",
        attrs: {
          role: "img",
          "aria-label": `${serverPct}% of the visible text came from the server`,
        },
        children: [server, client],
      }),
      el("div", {
        className: "split-legend",
        children: [
          el("span", {
            children: [
              el("b", { text: `${serverPct}%` }),
              document.createTextNode(
                ` ${label("fromServer", "from server")}`,
              ),
            ],
          }),
          el("span", {
            children: [
              el("b", { text: `${100 - serverPct}%` }),
              document.createTextNode(
                ` ${label("fromJavaScript", "added by JavaScript")}`,
              ),
            ],
          }),
        ],
      }),
    ],
  });
}

/** A labelled number tile. */
function stat(name, value) {
  return el("div", {
    className: "stat",
    children: [
      el("div", { className: "stat-label", text: name }),
      el("div", { className: "stat-value", text: value }),
    ],
  });
}

/**
 * Overview tab: the numbers a developer reads first, plus detected stacks.
 *
 * @param {Object} result
 * @param {{topSignals?: boolean}} [options] - Whether to show the legacy
 *   top-three signals. The panel disables them because the full evidence list
 *   is in the next column; decision-path cards are shown independently.
 */
function renderOverview(result, options = {}) {
  const showTopSignals = options.topSignals !== false;
  const assessable = result.assessable !== false;
  const info = result.detailedInfo || {};
  const comparison = info.contentComparison;
  const delivery = info.delivery;
  const timing = info.timing;
  const frag = document.createDocumentFragment();

  const stats = el("div", { className: "stats" });
  stats.appendChild(stat("SSR score", `${info.ssrScore ?? 0}`));
  stats.appendChild(stat("CSR score", `${info.csrScore ?? 0}`));
  stats.appendChild(stat("SSR share", `${info.ssrPercentage ?? 50}%`));
  if (comparison) {
    stats.appendChild(stat("In HTML", num(comparison.rawLength)));
    stats.appendChild(stat("On screen", num(comparison.renderedLength)));
    if (assessable && comparison.wordCoverage != null) {
      stats.appendChild(
        stat("Words from server", `${Math.round(comparison.wordCoverage * 100)}%`),
      );
    }
  }
  if (delivery && delivery.ttfb != null) stats.appendChild(stat("TTFB", ms(delivery.ttfb)));
  if (timing) {
    stats.appendChild(stat("DOM ready", ms(timing.domContentLoaded)));
    if (timing.firstContentfulPaint != null) {
      stats.appendChild(stat("First paint", ms(timing.firstContentfulPaint)));
    }
  }
  frag.appendChild(el("section", { className: "card", children: [stats] }));

  const stacks = [];
  for (const name of info.frameworks || []) stacks.push({ name, tone: "ssr" });
  for (const name of info.generators || []) stacks.push({ name, tone: "hybrid" });

  if (stacks.length) {
    frag.appendChild(
      el("section", {
        className: "card",
        children: [
          el("div", {
            className: "card-title",
            text: label("detectedStack", "Detected stack"),
          }),
          el("div", {
            className: "chips",
            children: stacks.map((s) =>
              el("span", { className: "chip", dataset: { tone: s.tone }, text: s.name }),
            ),
          }),
        ],
      }),
    );
  }

  const decisionSteps = result.decision ? describeDecision(result.decision) : null;
  const top = showTopSignals && !result.decision
    ? (result.signals || []).filter((s) => s.weight).slice(0, 3)
    : [];
  if (decisionSteps?.length || top.length) {
    frag.appendChild(
      el("section", {
        className: "card",
        children: [
          el("div", {
            className: "card-title",
            text: label("whyThisVerdict", "Why this verdict"),
          }),
          ...(decisionSteps
            ? decisionSteps.map((step) =>
                renderSignal({ ...step, impact: "info", weight: 0 }),
              )
            : top.map(renderSignal)),
        ],
      }),
    );
  }

  if (options.jev) frag.appendChild(renderJevCard(options.jev));
  if (options.serverView) frag.appendChild(renderServerViewCard(options.serverView));

  return frag;
}

function renderServerViewCard(serverView) {
  const button = el("button", {
    className: "btn",
    text:
      serverView.status === "loading"
        ? label("serverViewOpening", "Opening…")
        : label("serverViewButton", "See server view"),
    attrs: {
      type: "button",
      disabled: serverView.status === "loading" ? "disabled" : null,
    },
  });
  if (typeof serverView.onOpen === "function") {
    button.addEventListener("click", serverView.onOpen);
  }

  const children = [
    el("div", {
      className: "server-view-row",
      children: [
        el("p", {
          className: "server-view-hint",
          text: label(
            "serverViewHint",
            "Compare the HTML the server sent with what you see now.",
          ),
        }),
        button,
      ],
    }),
  ];
  if (serverView.status === "error") {
    children.push(
      el("p", {
        className: "server-view-error",
        attrs: { "aria-live": "polite" },
        text: `${label("serverViewFailed", "Couldn't open the server view")}${
          serverView.errorMessage ? ` (${serverView.errorMessage})` : ""
        }`,
      }),
    );
  }

  return el("section", {
    className: "card server-view-card",
    children,
  });
}

function renderJevCard(jev) {
  const canCompare = jev.source === "fetch";
  const button = el("button", {
    className: "btn btn-primary",
    text:
      jev.status === "loading"
        ? label("jevAsking", "Asking Jev…")
        : label("jevAskButton", "Ask Jev"),
    attrs: {
      type: "button",
      disabled: !canCompare || jev.status === "loading" ? "disabled" : null,
    },
  });
  if (typeof jev.onAsk === "function") button.addEventListener("click", jev.onAsk);

  const children = [
    el("div", {
      className: "card-title",
      text: label("jevCardTitle", "Uncertain result — ask a second opinion"),
    }),
    button,
  ];

  if (!canCompare) {
    children.push(
      el("p", {
        className: "jev-message",
        text: label(
          "jevUnavailable",
          "The site refused a second copy of its HTML, so there is nothing to compare.",
        ),
      }),
    );
  }

  if (jev.status === "result" && jev.result) {
    const server = window.SSRJev.jevVerdict(jev.result.contentInInitialHtml) === "server";
    const probability = server
      ? jev.result.contentInInitialHtml
      : 1 - jev.result.contentInInitialHtml;
    const percent = Math.round(probability * 100);
    children.push(
      el("p", {
        className: "jev-message",
        attrs: { "aria-live": "polite" },
        text: server
          ? label(
              "jevResultServer",
              "Jev: the main content is in the server HTML ({percent}%)",
            ).replace("{percent}", String(percent))
          : label(
              "jevResultBrowser",
              "Jev: the main content is built by JavaScript in the browser ({percent}%)",
            ).replace("{percent}", String(percent)),
      }),
      el("p", {
        className: "jev-note",
        text: label(
          "jevResultNote",
          "Second opinion from TypeSafe's Jev — it does not change the verdict above.",
        ),
      }),
    );
  } else if (jev.status === "error") {
    const message =
      jev.errorKind === "auth"
        ? label("jevErrorAuth", "Jev rejected the API key — check it in Settings")
        : jev.errorKind === "rate"
          ? label("jevErrorRate", "Jev's rate limit was hit, try again in a minute")
          : `${label("jevErrorReach", "Couldn't reach Jev")} (${jev.errorMessage || "request failed"})`;
    children.push(
      el("p", {
        className: "jev-message jev-error",
        attrs: { "aria-live": "polite" },
        text: message,
      }),
    );
  }

  return el("section", {
    className: "card jev-card",
    children,
  });
}

/**
 * The points a signal contributed, with its side and its sign.
 *
 * Weights can be negative: the decisive-CSR cap removes SSR points rather than
 * adding CSR ones, and rendering that as "CSR +80" would claim evidence that
 * was never found.
 *
 * @param {{impact: string, weight: number}} signal
 * @returns {string}
 */
function formatWeight(signal) {
  const side = { csr: "CSR", hybrid: "HYB" }[signal.impact] || "SSR";
  const sign = signal.weight < 0 ? "\u2212" : "+";
  return `${side} ${sign}${Math.abs(signal.weight)}`;
}

/** One evidence row. */
function renderSignal(signal) {
  return el("div", {
    className: "signal",
    dataset: { impact: signal.impact || "info" },
    children: [
      el("div", { className: "signal-mark" }),
      el("div", {
        className: "signal-body",
        children: [
          el("div", {
            className: "signal-head",
            children: [
              el("div", { className: "signal-label", text: signal.label }),
              signal.weight
                ? el("span", {
                    className: "signal-weight",
                    text: formatWeight(signal),
                  })
                : null,
            ],
          }),
          signal.detail ? el("div", { className: "signal-detail", text: signal.detail }) : null,
        ],
      }),
    ],
  });
}

/**
 * Signals tab: every piece of evidence, scored ones first.
 * @param {Object} result
 */
function renderSignals(result) {
  const signals = result.signals || [];
  if (!signals.length) {
    return el("div", { className: "empty", text: "No signals were recorded." });
  }

  const scored = signals.filter((s) => s.weight);
  const context = signals.filter((s) => !s.weight);
  const frag = document.createDocumentFragment();

  if (scored.length) {
    frag.appendChild(
      el("section", {
        className: "card",
        children: [
          el("div", {
            className: "card-title",
            text: label("scoredEvidence", "Scored evidence"),
          }),
          ...scored.map(renderSignal),
        ],
      }),
    );
  }

  if (context.length) {
    frag.appendChild(
      el("section", {
        className: "card",
        children: [
          el("div", {
            className: "card-title",
            text: label("context", "Context"),
          }),
          ...context.map(renderSignal),
        ],
      }),
    );
  }

  return frag;
}

/** Key/value list helper. */
function kv(pairs) {
  const list = el("dl", { className: "kv" });
  for (const [key, value] of pairs) {
    if (value == null || value === "") continue;
    list.appendChild(el("dt", { text: key }));
    list.appendChild(el("dd", { text: String(value) }));
  }
  return list;
}

/**
 * Delivery tab: how the document travelled, straight from response headers.
 * @param {Object} result
 */
function renderDelivery(result) {
  const delivery = (result.detailedInfo || {}).delivery;

  if (!delivery || !delivery.available) {
    return el("div", {
      className: "empty",
      text: "Response headers were not available for this page, so delivery could not be classified.",
    });
  }

  const frag = document.createDocumentFragment();

  frag.appendChild(
    el("section", {
      className: "card",
      children: [
        el("div", { className: "card-title", text: delivery.modeLabel }),
        el("div", { className: "signal-detail", text: delivery.modeDetail }),
      ],
    }),
  );

  frag.appendChild(
    el("section", {
      className: "card",
      children: [
        el("div", {
          className: "card-title",
          text: label("transport", "Transport"),
        }),
        kv([
          ["CDN / host", delivery.cdn],
          ["Origin runtime", delivery.runtime],
          ["Server", delivery.server],
          ["X-Powered-By", delivery.poweredBy],
          ["Cache state", delivery.cacheState],
          // Only when more than one tier answered: a single layer is already
          // the line above it, and repeating it reads like a second fact.
          [
            label("cacheLayers", "Cache layers"),
            delivery.cacheLayers && delivery.cacheLayers.length > 1
              ? delivery.cacheLayers.map((l) => `${l.header}: ${l.state}`).join(" · ")
              : null,
          ],
          ["Age", delivery.age != null ? `${delivery.age}s` : null],
          ["Cache-Control", delivery.cacheControl],
          ["Shared max-age", delivery.sMaxAge != null ? `${delivery.sMaxAge}s` : null],
          [
            "Stale-while-revalidate",
            delivery.staleWhileRevalidate != null ? `${delivery.staleWhileRevalidate}s` : null,
          ],
          ["Compression", delivery.compression],
          ["Vary", delivery.varies],
          ["Last-Modified", delivery.lastModified],
          ["TTFB", delivery.ttfb != null ? ms(delivery.ttfb) : null],
        ]),
      ],
    }),
  );

  if (delivery.serverTiming && delivery.serverTiming.length) {
    frag.appendChild(
      el("section", {
        className: "card",
        children: [
          el("div", { className: "card-title", text: "Server-Timing" }),
          kv(
            delivery.serverTiming.map((entry) => [
              entry.description || entry.name,
              entry.duration ? `${entry.duration} ms` : entry.name,
            ]),
          ),
        ],
      }),
    );
  }

  return frag;
}

/**
 * Diff tab: which regions the server sent and which JavaScript built.
 * @param {Object} result
 */
function renderDiff(result, options = {}) {
  const diff = (result.detailedInfo || {}).domDiff;

  if (!diff || !diff.available) {
    return el("div", {
      className: "empty",
      text: "The pre-JavaScript HTML could not be fetched, so regions cannot be compared.",
    });
  }

  const frag = document.createDocumentFragment();

  const stats = el("div", { className: "stats" });
  stats.appendChild(stat("From server", num(diff.serverChars)));
  stats.appendChild(stat("Added by JS", num(diff.clientChars)));
  stats.appendChild(stat("Elements", num(diff.rawElements)));
  stats.appendChild(stat("After scripts", num(diff.renderedElements)));
  frag.appendChild(el("section", { className: "card", children: [stats] }));

  if (options.highlight && diff.regions.length > 0) {
    const highlight = options.highlight;
    const working = highlight.status === "working";
    const button = el("button", {
      className: "btn",
      attrs: {
        type: "button",
        id: "highlight-toggle",
        "aria-pressed": String(Boolean(highlight.active)),
        "aria-busy": working ? "true" : null,
        disabled: working ? "" : null,
      },
      text: label(
        highlight.active ? "removeHighlight" : "highlightRegions",
        highlight.active ? "Remove highlight" : "Highlight on page",
      ),
    });
    button.addEventListener("click", () => {
      if (typeof highlight.onToggle === "function") highlight.onToggle();
    });

    let statusText;
    if (highlight.status === "shown") {
      statusText = label(
        "highlightStatus",
        `Outlined ${highlight.drawn} of ${highlight.total} regions. Press Esc on the page to remove them.`,
        [String(highlight.drawn), String(highlight.total)],
      );
    } else if (highlight.status === "none") {
      statusText = label(
        "highlightNoneFound",
        "None of these regions are on the page any more. Analyze again.",
      );
    } else if (highlight.status === "error") {
      statusText = label("highlightFailed", "Could not draw on this page.");
    } else {
      statusText = label(
        "highlightHint",
        "Outline each region on the page, coloured by where it came from.",
      );
    }
    frag.appendChild(
      el("div", {
        className: "highlight-row",
        children: [
          button,
          el("p", {
            className: "highlight-status",
            attrs: { role: "status" },
            text: statusText,
          }),
        ],
      }),
    );
  }

  if (!diff.regions.length) {
    frag.appendChild(
      el("div", { className: "empty", text: "This page has no regions large enough to compare." }),
    );
    return frag;
  }

  const rows = diff.regions.map((region) => {
    const serverChars = regionServerChars(region);
    const serverPct = regionServerPct(region);
    const server = el("div", { className: "split-server" });
    const client = el("div", { className: "split-client" });
    server.style.width = `${serverPct}%`;
    client.style.width = `${100 - serverPct}%`;

    const tone = { server: "ssr", client: "csr", mixed: "hybrid" }[region.origin];

    return el("div", {
      className: "region",
      children: [
        el("div", {
          className: "region-head",
          children: [
            el("div", { className: "region-label", text: region.label }),
            el("span", { className: "chip", dataset: { tone }, text: region.origin }),
          ],
        }),
        region.label !== region.key
          ? el("div", { className: "region-key", text: region.key })
          : null,
        el("div", {
          className: "region-track",
          attrs: {
            role: "img",
            "aria-label": `${num(serverChars)} characters from server, ${num(region.addedChars)} added by JavaScript`,
          },
          children: [server, client],
        }),
        el("div", {
          className: "split-legend",
          children: [
            el("span", { text: `${num(serverChars)} from server` }),
            el("span", { text: `${num(region.addedChars)} added` }),
          ],
        }),
      ],
    });
  });

  // No card title: both surfaces already label this section — the popup with
  // its tab, the panel with its column heading — and a third "Regions" in a
  // row reads like a bug.
  frag.appendChild(el("section", { className: "card", children: rows }));

  return frag;
}

if (typeof window !== "undefined") {
  window.SSRReport = {
    el,
    kv,
    stat,
    num,
    ms,
    regionServerPct,
    verdictKind,
    verdictMeaning,
    verdictBadge,
    confidenceLevelLabel,
    historyConfidenceText,
    renderVerdict,
    renderOverview,
    describeDecision,
    renderJevCard,
    renderServerViewCard,
    renderSignal,
    renderSignals,
    renderDelivery,
    renderDiff,
  };
}
