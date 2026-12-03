import React from 'react';
import $ from 'jquery';
import ReactDOM from 'react-dom';
import './style.scss'
import * as serviceWorker from './serviceWorker';

function formatPercentVariation(p) {
  if (p !== undefined) {
    return "+" + (p * 100).toFixed(1) + " %";
  } else {
    return "";
  }
}

function formatBytes(n) {
  if (n === undefined || n === null) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return (i === 0 ? v.toFixed(0) : v.toFixed(2)) + " " + units[i];
}

// Seconds as "45.3 s", "2 min 21 s" or "1 h 05 min": a build is read at a
// glance, and two builds a minute apart still read as different.
function formatDuration(secs) {
  if (secs === undefined || secs === null) return "—";
  if (secs < 60) return secs.toFixed(1) + " s";
  const total = Math.round(secs);
  if (total < 3600) return Math.floor(total / 60) + " min " + (total % 60) + " s";
  const minutes = Math.floor((total % 3600) / 60);
  return Math.floor(total / 3600) + " h " + (minutes < 10 ? "0" + minutes : minutes) + " min";
}

function numberWithCommas(x) {
  x = x.toString();
  let pattern = /(-?\d+)(\d{3})/
  while (pattern.test(x)) {
    x = x.replace(pattern, "$1,$2");
  }
  return x;
}

function stats(timings) {
  const total = timings.reduce(((pv, cv) => pv + cv), 0);
  return {
    average: total / timings.length,
    total,
    sampleCount: timings.length
  };
}

function aggregate(query) {
  if (query.duration.length === 0) {
    return { query: query.query, className: "unsupported", unsupported: true }
  }
  var res = stats(query.duration);
  res.count = query.count;
  res.query = query.query;
  return res;
}

// The statistics the summary can rank by, all taken over per-query mean
// latency, the same values the per-query table's summary rows show.
const STATS = [["average", "Average"], ["p50", "P50"], ["p90", "P90"]];

// One engine's statistic over a collection type's queries, or undefined when
// any of them is unsupported (an engine that skips the hard queries must not
// look fast for it).
function shapeStat(queries, stat) {
  if (!queries || queries.length === 0) return undefined;
  const means = [];
  for (const q of queries) {
    if (!q.duration || q.duration.length === 0) return undefined;
    means.push(q.duration.reduce((a, b) => a + b, 0) / q.duration.length);
  }
  if (stat === "average") return means.reduce((a, b) => a + b, 0) / means.length;
  means.sort((a, b) => a - b);
  return means[Math.round((means.length - 1) * (stat === "p50" ? 0.5 : 0.9))];
}

// The baseline column, in order of authority: named by the run, else the
// lucene-named column (which is only correct by convention), else none. A
// single-engine view has no baseline at all: a column normalised against
// itself is 1.00 everywhere and says nothing, so it reports absolute times.
function baselineOf(data, engines) {
  if (engines.length < 2) return undefined;
  const declared = (data.run || {}).baseline;
  return engines.includes(declared) ? declared
    : engines.find(e => e.toLowerCase().indexOf("lucene") >= 0);
}

// A query's type (its first plain tag, "global" aside) and its number of
// terms (from the "<type>:num_tokens_<n>" tag; a query without one is a
// single term).
function queryInfo(tags) {
  const types = tags.filter(t => t.indexOf(":") < 0 && t !== "global");
  const terms = tags.find(t => t.indexOf(":num_tokens_") > 0);
  return { type: types[0] || "term", terms: terms ? terms.split(":num_tokens_")[1] : "1" };
}

// "2" < "3" < ">3" < "5_10" < "10_15": by the leading number, ">n" just after n.
function termsOrder(t) {
  const n = parseFloat(t.replace(">", ""));
  return t.startsWith(">") ? n + 0.5 : n;
}

// Column order: every infino column together (the release, then main, then any
// fork branch spliced in as name@branch), Lucene next, everything else after in
// data order.
function orderEngines(engines) {
  const isInfino = e => e.toLowerCase().indexOf("infino") >= 0;
  const infino = engines.filter(e => isInfino(e) && e.indexOf("@") < 0)
    .concat(engines.filter(e => isInfino(e) && e.indexOf("@") >= 0));
  const lucene = engines.find(e => !isInfino(e) && e.toLowerCase().indexOf("lucene") >= 0);
  const head = lucene ? infino.concat([lucene]) : infino;
  return head.concat(engines.filter(e => head.indexOf(e) < 0));
}

// A column label a reader can scan: "lucene-10.5.0-bp" becomes "Lucene-bp 10.5.0"
// over "+ doc reordering". Unknown names fall back to splitting off the version.
function engineLabel(name) {
  const m = /^([a-z]+)-?(.*)$/i.exec(name) || [name, name, ""];
  const pretty = { lucene: "Lucene", iresearch: "IResearch", infino: "infino", tantivy: "tantivy", turbopuffer: "turbopuffer" };
  let base = pretty[m[1].toLowerCase()] || m[1];
  let rest = m[2];
  let sub = "";
  let reordered = false;
  if (/-bp$/.test(rest)) { rest = rest.replace(/-bp$/, ""); reordered = true; base += "-bp"; }
  if (base === "infino" && !/^platform/.test(rest)) reordered = true;
  if (rest === "main") sub = "unreleased";
  else if (base === "infino" && /^\d/.test(rest)) sub = "release";
  if (name.toLowerCase() === "turbopuffer") sub = "published numbers";
  return { title: (base + " " + rest).trim(), sub, reordered };
}

function EngineHeader({ name }) {
  const l = engineLabel(name);
  return <span className="eng-h" title={name}>{l.title}{l.sub ? <small>{l.sub}</small> : null}{l.reordered ? <small>+ doc reordering</small> : null}</span>;
}

// The engine with the lowest value in a row, or undefined when fewer than two
// engines have a value (a lone engine leads nothing).
function leaderOf(values) {
  const present = Object.keys(values).filter(e => values[e] !== undefined);
  if (present.length < 2) return undefined;
  return present.reduce((a, b) => (values[b] < values[a] ? b : a));
}

// Each engine's place in a row (1 = lowest value), plus the row's highest value
// for scaling bars. Equal values share a place.
function rowRanks(values) {
  const vs = Object.values(values).filter(v => v !== undefined).sort((a, b) => a - b);
  const rank = {};
  for (const e of Object.keys(values)) {
    if (values[e] !== undefined) rank[e] = vs.indexOf(values[e]) + 1;
  }
  return { rank, max: vs[vs.length - 1] };
}

function ordinal(n) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
  return n + s;
}

// Bar scale, relative to the baseline: 1.00 is a full bar at BAR_BASE% of the
// cell, and a value slower than the baseline continues past it in red, up to
// 1 + BAR_OVER_MAX, beyond which it stops at the cell edge (the value above it
// carries the exact figure). The 80% is repeated in style.scss's track.
const BAR_BASE = 80;
const BAR_OVER_MAX = 0.25;

function ratioBar(v) {
  const fill = Math.min(v, 1) * BAR_BASE;
  const over = Math.min(Math.max(v - 1, 0), BAR_OVER_MAX) / BAR_OVER_MAX * (100 - BAR_BASE);
  return (
    <div className="hl-bar">
      <span className="hl-fill" style={{ width: fill + "%" }} />
      {over > 0 ? <span className="hl-over" style={{ width: over + "%" }} /> : null}
    </div>
  );
}

// One ranked cell: the value, its bar (relative to the baseline; with no
// baseline, to the row's slowest engine), and the engine's place in the row.
// 1st is filled, 2nd and 3rd get a lighter shade of the same colour, the rest
// stay grey.
function rankedCell(v, text, place, max, absolute, key) {
  if (v === undefined) return <td className="hl-cell" key={key}>—</td>;
  const tier = place === 1 ? " hl-leader" : (place <= 3 ? " hl-p" + place : "");
  return (
    <td className={"hl-cell" + tier} key={key}>
      <div className="hl-val">{text}</div>
      {absolute
        ? <div className="hl-bar"><span className="hl-fill" style={{ width: (v / max) * BAR_BASE + "%" }} /></div>
        : ratioBar(v)}
      <div className="hl-gap">
        <b>{ordinal(place)}</b>
      </div>
    </td>
  );
}

// The summary, laid out like ClickBench: one row per engine, fastest first,
// for one collection type. Each value is the chosen statistic over all of
// that collection type's queries (no query filter, so the summary stays a
// fixed reading of the run), relative to the baseline. The bar is grey up to
// the baseline and red for the part slower than it, as in the tables below,
// and a dashed line marks where the baseline sits.
function Summary({ data, mode, stat, selected }) {
  const modeData = data.results[mode];
  const engines = orderEngines(Object.keys(modeData).filter(e => selected.has(e)));
  const base = baselineOf(data, engines);
  const value = {};
  for (const e of engines) value[e] = shapeStat(modeData[e], stat);
  const baseValue = base ? value[base] : undefined;
  const rows = engines.filter(e => value[e] !== undefined)
    .map(e => ({ e, v: value[e], r: baseValue ? value[e] / baseValue : value[e] }))
    .sort((a, b) => a.r - b.r);
  const statName = stat === "average" ? "average" : stat.toUpperCase();
  const queryCount = engines.length ? modeData[engines[0]].length : 0;
  if (rows.length === 0) {
    return <div className="headline"><p className="summary-empty">Select at least one engine.</p></div>;
  }
  const max = rows[rows.length - 1].r;
  const basePos = baseValue ? 100 / max : null;
  return (
    <div className="headline">
      <div className="headline-title">
        Query time, {mode}{" "}
        <span className="headline-hint">
          {baseValue
            ? <>({statName} over all {queryCount} queries, relative to {engineLabel(base).title} = 1.00; lower is better)</>
            : <>({statName} over all {queryCount} queries; no baseline selected, so absolute)</>}
        </span>
      </div>
      <div className="table-scroll">
        <table className="summary-table">
          <thead>
            <tr>
              <th className="s-eng">Engine</th>
              <th className="s-bar">Relative query time{basePos !== null ? <small>dashed line = {engineLabel(base).title}</small> : null}</th>
              <th className="s-val">{STATS.find(s => s[0] === stat)[1]}<small>latency</small></th>
              <th className="s-rel">{baseValue ? "vs " + engineLabel(base).title.split(" ")[0] : ""}<small>rank</small></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x, i) => {
              const w = x.r / max * 100;
              const fill = basePos === null ? w : Math.min(w, basePos);
              const over = w - fill;
              return (
                <tr key={"s-" + x.e} className={i < 3 ? "s-p" + (i + 1) : ""}>
                  <td className="s-eng"><EngineHeader name={x.e} /></td>
                  <td className="s-bar">
                    <div className="s-track">
                      <span className="s-fill" style={{ width: fill + "%" }} />
                      {over > 0.01 ? <span className="s-over" style={{ width: over + "%" }} /> : null}
                      {basePos !== null && basePos < 100 ? <i className="s-base" style={{ left: basePos + "%" }} /> : null}
                    </div>
                  </td>
                  <td className="s-val">{numberWithCommas(Math.round(x.v))} µs</td>
                  <td className="s-rel">{baseValue ? x.r.toFixed(2) : ""}<small><b>{ordinal(i + 1)}</b></small></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// The two query sets are separate pages: the root and /full carry the full
// set, /tpuf turbopuffer's. A page published for a fork or a scale run has a
// label in its title and no sibling to switch to, so it gets no switch.
function querySetLinks(data) {
  if (document.title !== "Search benchmark, the game") return null;
  const name = ((data.run || {}).queries || {}).name;
  const path = window.location.pathname;
  if (name === "queries-tpuf.txt" && /\/tpuf\/(index\.html)?$/.test(path)) return { full: "../", tpuf: null };
  if (name === "queries-full.txt") return { full: null, tpuf: /\/full\/(index\.html)?$/.test(path) ? "../tpuf/" : "tpuf/" };
  return null;
}

function Chip({ on, onClick, children }) {
  return <button type="button" className="chip" aria-pressed={on ? "true" : "false"} onClick={onClick}>{children}</button>;
}

// The filters over every table on the page.
function Filters({ data, modes, engines, state, setState }) {
  const links = querySetLinks(data);
  const queries = (data.run || {}).queries || {};
  const setLink = (href, text) => href === null
    ? <span className="chip" aria-current="page">{text}</span>
    : <a className="chip" href={href}>{text}</a>;
  const toggle = e => {
    const selected = new Set(state.selected);
    if (selected.has(e)) selected.delete(e); else selected.add(e);
    setState({ selected });
  };
  return (
    <div className="filters">
      {links ? (
        <div className="filter-row">
          <div className="filter-label">Query set</div>
          <div className="chips">
            {setLink(links.full, "Full query set")}
            {setLink(links.tpuf, "turbopuffer queries")}
          </div>
        </div>
      ) : null}
      <div className="filter-row">
        <div className="filter-label">Collection type</div>
        <div className="chips">
          {modes.map(m => <Chip key={m} on={state.mode === m} onClick={() => setState({ mode: m })}>{m}</Chip>)}
        </div>
      </div>
      <div className="filter-row">
        <div className="filter-label">Statistic</div>
        <div className="chips">
          {STATS.map(([k, t]) => <Chip key={k} on={state.stat === k} onClick={() => setState({ stat: k })}>{t}</Chip>)}
        </div>
      </div>
      <div className="filter-row">
        <div className="filter-label">Engines</div>
        <div className="chips">
          {orderEngines(engines).map(e => <Chip key={e} on={state.selected.has(e)} onClick={() => toggle(e)}>{engineLabel(e).title}</Chip>)}
          <button type="button" className="link-button" onClick={() => setState({ selected: new Set(engines) })}>all</button>
        </div>
      </div>
      {queries.name === "queries-tpuf.txt" ? (
        <p className="filter-note">
          The {queries.count} queries from turbopuffer's published <a href="https://turbopuffer.github.io/search-benchmark-game/">search benchmark</a>,
          run here on the other engines. The turbopuffer column is their published numbers.
        </p>
      ) : null}
    </div>
  );
}

// One per-engine build metric (a map engine -> number) as a ranked row, the
// lowest value leading. Bars are relative to Lucene, as in the latency table;
// without a Lucene column they fall back to the row's largest value. Renders
// nothing when no engine carries the metric, which is every results.json that
// predates its recording.
function EngineMetric({ values, title, hint, label, format, keyPrefix }) {
  if (!values || Object.keys(values).length === 0) return null;
  const present = Object.keys(values).filter(e => values[e] !== undefined && values[e] !== null);
  if (present.length === 0) return null;
  const engines = orderEngines(present);
  const luceneKey = engines.find(e => e.toLowerCase().indexOf("lucene") >= 0);
  const base = luceneKey ? values[luceneKey] : undefined;
  const row = Object.fromEntries(engines.map(e => [e, base ? values[e] / base : values[e]]));
  const ranks = rowRanks(row);
  return (
    <div className="headline">
      <div className="headline-title">
        {title}{luceneKey ? <span className="headline-hint"> {hint}</span> : null}
      </div>
      <table className="headline-table">
        <thead>
          <tr>
            <th>Metric</th>
            {engines.map(engine => <th key={keyPrefix + "-h-" + engine}><EngineHeader name={engine} /></th>)}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="hl-engine">{label}</td>
            {engines.map(engine => rankedCell(row[engine], format(values[engine]), ranks.rank[engine], ranks.max, !base, keyPrefix + "-s-" + engine))}
          </tr>
          {base ? (
            <tr>
              <td className="hl-engine">vs Lucene</td>
              {engines.map(engine => (
                <td className="hl-cell" key={keyPrefix + "-r-" + engine}>{(values[engine] / base).toFixed(2)}</td>
              ))}
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

// On-disk index size per engine, from data.index_sizes (bytes recorded at
// build time), with the smallest highlighted.
// A per-engine map narrowed to the engines selected in the filters.
function onlySelected(values, selected) {
  return values && Object.fromEntries(Object.entries(values).filter(([e]) => selected.has(e)));
}

function IndexSize({ data, selected }) {
  return (
    <EngineMetric values={onlySelected(data.index_sizes, selected)} title="Index size on disk"
      hint="(and relative to Lucene = 1.00; >1 = larger)" label="Size"
      format={formatBytes} keyPrefix="is" />
  );
}

// Wall clock of each engine's complete index build, from data.index_times
// (seconds recorded when the run built the index): ingest through the final
// merge or optimize that gives the index its benched shape, so it is the time
// a user waits before the first query. An engine whose index the run did not
// build (a hosted table, a scale index built out of band) carries none.
function IndexTime({ data, selected }) {
  return (
    <EngineMetric values={onlySelected(data.index_times, selected)} title="Time to build the index"
      hint="(ingest through the final merge/optimize; and relative to Lucene = 1.00; >1 = slower)" label="Build"
      format={formatDuration} keyPrefix="it" />
  );
}


// What produced this page: corpus, document count, query set, and when it ran.
// Renders nothing for runs whose results.json predates this block, which is
// every file committed before it existed.
//
// Styling rides the existing .headline / .details classes plus inline spacing,
// so the committed stylesheet needs no change and only the script bundle has
// to be rebuilt for this to appear.
function RunProvenance({ data }) {
  const run = data.run;
  if (!run || run.error) return null;
  const rows = [];
  if (run.corpus) {
    const c = run.corpus;
    const parts = [c.name];
    if (c.docs != null) parts.push(numberWithCommas(c.docs) + " documents");
    if (c.bytes != null) parts.push(formatBytes(c.bytes));
    rows.push(["Corpus", parts.join(", ")]);
  }
  if (run.queries && run.queries.name) {
    rows.push(["Queries", run.queries.count != null
      ? numberWithCommas(run.queries.count) + " (" + run.queries.name + ")"
      : run.queries.name]);
  }
  if (run.started_utc) {
    rows.push(["Run", run.started_utc.replace("T", " ").replace("+00:00", "") + " UTC"]);
  }
  // Only the engines built from a working tree carry a commit; everything
  // else here is pinned and has nothing to attribute.
  if (run.engines) {
    const built = Object.keys(run.engines).sort().map((name) => {
      const e = run.engines[name];
      return name + " at " + e.commit + (e.dirty ? " (uncommitted changes)" : "");
    });
    if (built.length) rows.push(["Engine build", built.join(", ")]);
  }
  // Settings that change what a timing means without changing any code.
  if (run.reader) {
    const r = run.reader;
    const parts = [];
    if (r.cache_budget_gb) {
      parts.push(r.cache_budget_gb === "unset"
        ? "disk cache budget unset, so the engine default applies"
        : "disk cache budget " + numberWithCommas(r.cache_budget_gb) + " GB");
    }
    if (r.query_threads) {
      parts.push(r.query_threads + (r.query_threads === "1" ? " query thread" : " query threads"));
    }
    if (parts.length) rows.push(["Reader", parts.join(", ")]);
  }
  // Present only when this run built the index it queried (a scale build).
  if (run.build) {
    const b = run.build;
    const parts = [];
    if (b.ingest_secs != null) parts.push("ingest " + formatDuration(b.ingest_secs));
    if (b.compact_secs != null) parts.push("compaction " + formatDuration(b.compact_secs));
    if (b.superfiles != null) parts.push(numberWithCommas(b.superfiles) + (b.superfiles === 1 ? " superfile" : " superfiles"));
    if (b.index_bytes != null) parts.push(formatBytes(b.index_bytes) + " in object storage");
    if (parts.length) rows.push(["Index build", parts.join(", ")]);
  }
  if (rows.length === 0) return null;
  return (
    <div className="headline" style={{ marginTop: "2rem", marginBottom: "2.5rem" }}>
      <div className="headline-title">What produced this page</div>
      <ul className="details">
        {rows.map(([label, value]) => (
          <li key={"run-" + label}><b>{label}:</b> {value}</li>
        ))}
      </ul>
    </div>
  );
}

function stats_row(engines, name, className, stat) {
  const lead = leaderOf(Object.fromEntries(Object.entries(engines).map(([e, s]) => [e, s && s[stat]])));
  return <tr className={className + "-row"}>
            <td>{name}</td>
            {
              Object.entries(engines).map(kv => {
                var engine = kv[0];
                var engine_stats = kv[1];
                if (engine_stats !== undefined) {
                  return <td key={"result-" + engine} className={engine === lead ? "stat-leader" : ""}>
                    {numberWithCommas(Math.round(engine_stats[stat]))} μs
                </td>;
                } else {
                  return <td key={"result-" + engine}>
                    Some Unsupported Queries
                </td>;
                }
              })
            }
          </tr>;
}

function details_list(engine_details) {
  return <ul className="details">
    {
      (engine_details || []).map(detail => {
        return <li>{detail}</li>;
      })
    }
    </ul>;
}

class Benchmark extends React.Component {

  constructor(props) {
    super(props);
    // infino main is an unreleased build: off by default when a released
    // infino is on the page to stand for it, one click away otherwise.
    const isRelease = e => /^infino-\d/.test(e);
    const hideMain = props.engines.some(isRelease);
    this.state = {
      mode: props.modes.includes("TOP_10") ? "TOP_10" : props.modes[0],
      stat: "average",
      selected: new Set(props.engines.filter(e => !(hideMain && e === "infino-main"))),
      type: "ALL",
      terms: "ALL"
    };
  }

  filterQueries(queries) {
    const { type, terms } = this.state;
    return queries.filter(query => {
      const info = queryInfo(query.tags);
      return (type === "ALL" || info.type === type) && (terms === "ALL" || info.terms === terms);
    });
  }

  generateDataView() {
    var engines = {}
    var queries = {}
    var details = this.props.data.details;
    var mode_data = this.props.data.results[this.state.mode];
    for (var engine of orderEngines(Object.keys(mode_data).filter(e => this.state.selected.has(e)))) {
      var engine_queries = mode_data[engine];
      engine_queries = Array.from(this.filterQueries(engine_queries));
      engine_queries = engine_queries.map(aggregate);
      var total = 0
      var sampleCount = 0
      var p50 = 0
      var p90 = 0
      var p99 = 0
      var unsupported = false
      var all_latencies = []
      for (var query of engine_queries) {
        if (query.unsupported) {
          unsupported = true;
        } else {
          total += query.total;
          sampleCount += query.sampleCount;
          all_latencies.push(query.average);
        }
      }
      if (unsupported) {
        total = undefined;
        p50 = undefined;
        p90 = undefined;
        p99 = undefined;
      } else {
        total = sampleCount === 0 ? 0 : total / sampleCount;
        if (all_latencies.length !== 0) {
          all_latencies.sort(function(a, b) { return a - b; });
          p50 = all_latencies[Math.round((all_latencies.length - 1) * 0.5)];
          p90 = all_latencies[Math.round((all_latencies.length - 1) * 0.9)];
          p99 = all_latencies[Math.round((all_latencies.length - 1) * 0.99)];
        }
      }
      engines[engine] = unsupported ? undefined : { "average": total, "p50": p50, "p90": p90, "p99": p99 };
      for (let query of engine_queries) {
        var query_data = {};
        if (queries[query.query] !== undefined) {
          query_data = queries[query.query];
        }
        query_data[engine] = query
        queries[query.query] = query_data
      }
    }

    for (let query in queries) {
      let query_data = queries[query];
      var min_engine = null;
      var min_microsecs = 0;
      var max_engine = null;
      var max_microsecs = 0;
      for (let engine in query_data) {
        var engine_data = query_data[engine];
        if (engine_data.unsupported)
          continue;
        if (min_engine == null || engine_data.average < min_microsecs) {
          min_engine = engine;
          min_microsecs = engine_data.average;
        }
        if (max_engine == null || engine_data.average > max_microsecs) {
          max_engine = engine;
          max_microsecs = engine_data.average;
        }
      }
      for (let engine in query_data) {
        let engine_data = query_data[engine];
        if (engine_data.unsupported) continue;
        if (engine !== min_engine) {
          engine_data.variation = (engine_data.average - min_microsecs) / min_microsecs;
        }
      }
      // Only useful when two engines answered: a lone engine is both the
      // fastest and the slowest, and would be shaded as the slowest.
      if (min_engine != null && min_engine !== max_engine) {
        query_data[min_engine].className = "fastest";
        query_data[max_engine].className = "slowest";
      }
    }
    return { engines, queries, details };
  }

  render() {
    var data_view = this.generateDataView();
    const { data, modes, engines, types, terms } = this.props;
    const { mode, stat, selected } = this.state;
    return <div>
      <Filters data={data} modes={modes} engines={engines} state={this.state} setState={s => this.setState(s)} />
      <Summary data={data} mode={mode} stat={stat} selected={selected} />
      <IndexSize data={data} selected={selected} />
      <IndexTime data={data} selected={selected} />
      <RunProvenance data={data} />
      {/* These two filter only the per-query table; the ones at the top apply to every table. */}
      <form>
        <fieldset>
          <label htmlFor="queryTypeField">Type of query</label>
          <select id="queryTypeField" value={this.state.type} onChange={evt => this.setState({ type: evt.target.value })}>
            <option value="ALL" key="all">ALL</option>
            {types.map(([t, n]) => <option value={t} key={t}>{t} ({n})</option>)}
          </select>
          <label htmlFor="queryTermsField">Terms per query</label>
          <select id="queryTermsField" value={this.state.terms} onChange={evt => this.setState({ terms: evt.target.value })}>
            <option value="ALL" key="all">ALL</option>
            {terms.map(([t, n]) => <option value={t} key={t}>{t} ({n})</option>)}
          </select>
        </fieldset>
      </form>
      <table className="query-table">
        <thead>
          <tr>
            <th>Query</th>
            {
              Object.keys(data_view.engines).map((engine) => <th key={"col-" + engine}><details><summary><EngineHeader name={engine} /></summary>{ details_list(data_view.details[engine]) }</details></th>)
            }
          </tr>
        </thead>
        <tbody>
          { stats_row(data_view.engines, "AVERAGE", "average", "average") }
          {/* Percentiles are calculated across per-query averages. */}
          { stats_row(data_view.engines, "P50", "percentile", "p50") }
          { stats_row(data_view.engines, "P90", "percentile", "p90") }
          { stats_row(data_view.engines, "P99", "percentile", "p99") }
          {
            Object.entries(data_view.queries).map(kv => {
              var query = kv[0];
              var engine_queries = kv[1];
              return <tr>
                <td>{query}</td>
                {
                  Object.keys(data_view.engines).map(engine => {
                    var cell_data = engine_queries[engine];
                    if (cell_data.unsupported) {
                      return <td className={"data " + cell_data.className}></td>;
                    } else {
                      return <td className={"data " + cell_data.className}>
                        <div className="timing">{numberWithCommas(Math.round(cell_data.average))}  μs</div>
                        <div className="timing-variation">{formatPercentVariation(cell_data.variation)}</div>
                        <div className="count">{numberWithCommas(cell_data.count)} docs</div>
                      </td>;
                    }
                  })
                }
              </tr>
            })
          }
        </tbody>
      </table>
    </div>;
  }

}

$(function () {
  $.getJSON(process.env.PUBLIC_URL + "/results.json", (data) => {
    var modes = [];
    var engines = [];
    for (var mode in data.results) {
      modes.push(mode);
    }
    for (var engine in data.results[modes[0]]) {
      engines.push(engine);
    }
    // Query counts per type and per number of terms, for the two selects.
    const typeCounts = {};
    const termCounts = {};
    for (var query of data.results[modes[0]][engines[0]]) {
      const info = queryInfo(query.tags);
      typeCounts[info.type] = (typeCounts[info.type] || 0) + 1;
      termCounts[info.terms] = (termCounts[info.terms] || 0) + 1;
    }
    const types = Object.entries(typeCounts).sort((a, b) => a[0].localeCompare(b[0]));
    const terms = Object.entries(termCounts).sort((a, b) => termsOrder(a[0]) - termsOrder(b[0]));
    var el = document.getElementById("app-container");
    ReactDOM.render(<React.StrictMode>
      <Benchmark data={data} types={types} terms={terms} modes={modes} engines={engines} />
    </React.StrictMode>, el);
  });
});

// If you want your app to work offline and load faster, you can change
// unregister() to register() below. Note this comes with some pitfalls.
// Learn more about service workers: https://bit.ly/CRA-PWA
serviceWorker.unregister();
