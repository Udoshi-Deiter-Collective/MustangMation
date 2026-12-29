import { importPlan, type Strategy } from './importPlan';
import { VariantScenes } from './VariantScenes';
import { Fragment, useMemo, useState } from 'react';
import {
  ChartNoAxesCombined,
  ChevronRight,
  Columns2,
  CopyPlus,
  Download,
  Languages,
  Plus,
  Trash2,
  Upload,
  WandSparkles,
} from 'lucide-react';
import { hookIdeas } from './catalog';
import { applyVariant, variantDraft, type Campaign, type Result, type Variant } from './model';
import { type Controls, providerNotice } from './inspector';
import { useCreative } from './studio';
import {
  columnsFor,
  matchColumns,
  metricColumns,
  parseRows,
  rates,
  resultsFromFeed,
  variantSheet,
  variantsFromFeed,
  writeCsv,
  type ColumnMap,
  type Feed,
} from './batch';
import { ErrorLine, FileButton, IconButton, Modal, Note, Options, Spinner, TextField, Toggle, useTask } from './common';
import { saveFile } from './export';
import { Thumbnail } from './Preview';
import { Localization } from './Localization';

const keysOf = (c: Campaign) => ['Original', ...c.variants.map((row) => row.key)];
function exportRows(c: Campaign, metrics: boolean, full = false) {
  const text = metrics
    ? writeCsv(
        metricColumns,
        keysOf(c).map((key) => {
          const m = c.results.find((row) => row.key === key);
          return [key, m?.impressions ?? '', m?.clicks ?? '', m?.spend ?? '', m?.conversions ?? '', m?.revenue ?? ''];
        }),
      )
    : variantSheet(
        (c.variants.length ? c.variants : hookIdeas(c)).map((row) =>
          full && !row.sequence ? { ...row, sequence: {} } : row,
        ),
        full ? c.shots.length : 0,
      );
  saveFile(
    new Blob([text], { type: 'text/csv;charset=utf-8' }),
    metrics ? 'campaign-results.csv' : 'creative-variants.csv',
  );
}

function RowProof({ campaign: c }: { campaign: Campaign }) {
  const { library } = useCreative();
  const name = (id: string) => library.assets.find((a) => a.id === id)?.name ?? id;
  return (
    <div className="vc-stack vc-row-proof">
      <div className="vc-compare">
        {(c.kind === 'still' ? c.shots.slice(0, 1) : c.shots).map((shot, index) => (
          <div key={index}>
            <Thumbnail campaign={{ ...c, shots: [shot], kind: 'still' }} />
            <b dir="auto">
              {index + 1} · {shot.headline}
            </b>
            <small dir="auto">{shot.body}</small>
            <small>
              {[name(shot.media), shot.productLayer && name(shot.productLayer.asset)].filter(Boolean).join(' + ')}
            </small>
          </div>
        ))}
      </div>
      <div>
        <b>Product</b> <span dir="auto">{c.product}</span>
      </div>
      {c.url && (
        <div>
          <b>Destination</b> {c.url}
        </div>
      )}
      {c.alt && (
        <div>
          <b>Alt text</b> <span dir="auto">{c.alt}</span>
        </div>
      )}
      {c.kind !== 'still' && c.narration && (
        <div>
          <b>Transcript</b> <span dir="auto">{c.narration}</span>
        </div>
      )}
    </div>
  );
}

function BulkDialog({ controls, metrics, close }: { controls: Controls; metrics: boolean; close: () => void }) {
  const { edit, selectVariant } = controls;
  const { c, change } = edit;
  const { library, toast } = useCreative();
  const { run, busy, error } = useTask();
  const [feed, setFeed] = useState<Feed>([]);
  const [mapping, setMapping] = useState<ColumnMap>({});
  const [allScenes, setAllScenes] = useState(false);
  const [strategy, setStrategy] = useState<Strategy>('update');
  const [approved, setApproved] = useState<ReturnType<typeof importPlan>>();
  const existing = metrics ? c.results.length : c.variants.length;
  const [preview, setPreview] = useState<string>();
  const [showMap, setShowMap] = useState(false);
  const headers = Object.keys(feed[0] ?? {});
  const mapped = useMemo(() => {
    const results: Result[] = [],
      variants: Variant[] = [];
    let issue = '';
    if (feed.length) {
      try {
        if (metrics) results.push(...resultsFromFeed(feed, c, mapping));
        else {
          variants.push(...variantsFromFeed(feed, c, library.assets, mapping, allScenes));
          if (c.variants.length && strategy === 'update' && feed.some((row) => !row[mapping.key])) {
            variants.length = 0;
            throw new Error('Choose a key column with a value for each row to update an existing catalog.');
          }
        }
      } catch (e) {
        issue = e instanceof Error ? e.message : 'Check the column mapping.';
      }
    }
    return { results, variants, issue };
  }, [feed, metrics, c, mapping, library.assets, allScenes, strategy]);
  const { results, variants, issue } = mapped;
  const plan = useMemo(
    () =>
      importPlan(c, metrics ? { kind: 'performance', rows: results } : { kind: 'creative', rows: variants }, strategy),
    [c, metrics, results, variants, strategy],
  );
  const losses = plan.removed.length + plan.cleared.length;
  const ready = !plan.issue && !issue && !error && !busy && !plan.identical && (!losses || approved === plan);
  const read = ([file]: File[]) =>
    run(async () => {
      setPreview(undefined);
      setStrategy('update');
      setApproved(undefined);
      setFeed([]);
      setMapping({});
      if (file.size > 512000) throw new Error('Select a CSV file under 500 KB.');
      const rows = parseRows(await file.text());
      const fields = matchColumns(Object.keys(rows[0]), metrics);
      setMapping(fields);
      setShowMap((metrics ? metricColumns : ['headline']).some((key) => !fields[key]));
      setFeed(rows);
    });
  const save = () => {
    if (!ready || c !== edit.latest.current) return;
    change({ variants: plan.variants, results: plan.results });
    if (!metrics && plan.selection) selectVariant(plan.selection);
    toast(metrics ? 'Performance data imported.' : 'Variants imported.');
    close();
  };
  const count = variants.length + results.length;
  return (
    <Modal title={metrics ? 'Import results' : 'Import variants'} onClose={close} wide locked={busy}>
      <div className="vc-stack">
        <p>
          {metrics
            ? 'Enter measured totals for each key. Use one currency throughout, with no currency symbols or digit grouping.'
            : 'Import up to 100 products or localized ads. Give each a unique key. For media, enter a matching library filename or asset ID. Leave it empty to reuse the original.'}
        </p>
        <div className="vc-inline">
          <button type="button" className="vc-btn" onClick={() => exportRows(c, metrics)}>
            <Download size={16} />
            Download CSV template
          </button>
          {!metrics && (
            <button className="vc-btn" type="button" onClick={() => exportRows(c, false, true)}>
              <Download size={16} />
              Full ad CSV
            </button>
          )}
          <FileButton
            label="Choose CSV"
            accept=".csv,.tsv,text/csv,text/tab-separated-values"
            onFiles={read}
            disabled={busy}
          >
            <Upload size={16} /> Choose CSV
          </FileButton>
        </div>
        {!metrics && (
          <>
            <Toggle label="Apply every row to the full ad" checked={allScenes} onChange={setAllScenes} />
            <small>
              For a full ad, include a product image or transcript, or set scope to sequence. Use scene_2_headline,
              scene_2_body or scene_2_media for individual scenes. Other rows change the opening only.
            </small>
          </>
        )}
        {feed.length > 0 && (
          <>
            <div className="vc-row">
              <b>
                {feed.length} {feed.length === 1 ? 'row' : 'rows'} · {headers.length} columns
              </b>
              <button type="button" className="vc-link" aria-expanded={showMap} onClick={() => setShowMap(!showMap)}>
                {showMap ? 'Hide column mapping' : 'Match columns'}
              </button>
            </div>
            {showMap && (
              <div className="vc-feed-fields">
                {columnsFor(metrics).map((field) => (
                  <Options
                    key={field}
                    label={'Column for ' + field}
                    value={mapping[field] || ''}
                    options={[
                      { id: '', name: metrics || field === 'headline' ? 'Required' : 'Use default' },
                      ...headers,
                    ]}
                    onChange={(value) => setMapping((prev) => ({ ...prev, [field]: value }))}
                  />
                ))}
              </div>
            )}
            {!metrics && (
              <small>
                Use a destination URL and alt text per row. Check defaults with Preview. Price is appended to the body.
              </small>
            )}
          </>
        )}
        {existing > 0 && feed.length > 0 && (
          <Options<Strategy>
            label="Existing rows"
            value={strategy}
            onChange={setStrategy}
            options={[
              { id: 'update', name: 'Update matching keys and keep other rows' },
              { id: 'replace', name: 'Replace the list with this file' },
            ]}
          />
        )}
        <ErrorLine text={error || issue || (count ? plan.issue : '')} />
        {count > 0 && (
          <>
            <div
              className="vc-table"
              role="region"
              aria-label={metrics ? 'Imported results' : 'Catalog preview'}
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    {(metrics ? metricColumns : ['Key', 'Message', 'Action', 'Scope', 'Check']).map((name) => (
                      <th key={name}>{name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {variants.map((v) => {
                    const current = preview === v.key;
                    return (
                      <Fragment key={v.key}>
                        <tr>
                          <td>
                            <b>{v.key}</b>
                            {v.locale && <div>{v.locale}</div>}
                          </td>
                          <td dir="auto">
                            <b>{v.headline}</b>
                            <div>{v.body}</div>
                          </td>
                          <td dir="auto">{v.cta}</td>
                          <td>{v.sequence ? 'Full ad' : 'Opening'}</td>
                          <td>
                            <button
                              className="vc-link"
                              type="button"
                              aria-label={(current ? 'Close preview for row ' : 'Preview row ') + v.key}
                              aria-expanded={current}
                              onClick={() => setPreview(current ? undefined : v.key)}
                            >
                              {current ? 'Close' : 'Preview'}
                            </button>
                          </td>
                        </tr>
                        {current && (
                          <tr>
                            <td colSpan={5}>
                              <RowProof campaign={applyVariant(c, v)} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                  {results.map((v) => (
                    <tr key={v.key}>
                      <td>{v.key}</td>
                      <td>{v.impressions}</td>
                      <td>{v.clicks}</td>
                      <td>{v.spend}</td>
                      <td>{v.conversions}</td>
                      <td>{v.revenue}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {variants.some((v) => v.sequence) && (
              <Note>
                Full ad rows replace matching text and media. The new transcript is for captions. The original voice and
                clip sound are muted. The soundtrack stays.
              </Note>
            )}
            <div role="status" className="vc-stack">
              <b>
                {plan.added.length} new · {plan.changed.length} updated · {plan.removed.length} removed
              </b>
              {plan.identical ? (
                <small>These rows already match. No changes are needed.</small>
              ) : (
                <small>
                  {metrics
                    ? 'Amounts are totals for each key. New totals replace earlier amounts.'
                    : 'Only changed or removed ads lose their results.'}{' '}
                  Saving a new version requires approval again before publishing.
                </small>
              )}
              {!!plan.changed.length && <small>Updated keys · {plan.changed.join(', ')}</small>}
              {!!plan.removed.length && <small>Removed keys · {plan.removed.join(', ')}</small>}
              {!!plan.cleared.length && <small>Results to clear · {plan.cleared.join(', ')}</small>}
            </div>
            {!!losses && (
              <Toggle
                label="I have reviewed the rows and results to remove"
                checked={approved === plan}
                onChange={(value) => setApproved(value ? plan : undefined)}
              />
            )}
            <button type="button" className="vc-btn vc-primary" onClick={save} disabled={!ready}>
              Import {count} {count === 1 ? 'row' : 'rows'}
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}

function Comparison({ controls, close }: { controls: Controls; close: () => void }) {
  const { edit, selectVariant } = controls;
  const { c } = edit;
  const [sort, setSort] = useState('Original order');
  const rows = [undefined, ...c.variants].map((v) => ({
    v,
    r: c.results.find((entry) => entry.key === (v?.key ?? 'Original')),
  }));
  const num = (r?: Result) =>
    !r
      ? -1
      : sort === 'Return on ad spend'
        ? r.spend
          ? r.revenue / r.spend
          : -1
        : sort === 'Click-through rate'
          ? r.impressions
            ? r.clicks / r.impressions
            : -1
          : r.conversions;
  if (sort !== 'Original order') rows.sort((a, b) => num(b.r) - num(a.r));
  return (
    <Modal title="Compare creatives" wide onClose={close}>
      <div className="vc-stack">
        {c.results.length > 0 ? (
          <div className="vc-two">
            <Options
              label="Order by"
              value={sort}
              onChange={setSort}
              options={['Original order', 'Return on ad spend', 'Click-through rate', 'Conversions']}
            />
            <p>Based on your imported totals. Compare similar placements and time periods.</p>
          </div>
        ) : (
          <p>Open any version to edit it. Import measured results to compare performance.</p>
        )}
        <div className="vc-compare">
          {rows.map(({ v, r }) => {
            const data = r && rates(r);
            return (
              <button
                type="button"
                key={v?.key ?? 'Original'}
                onClick={() => {
                  selectVariant(v?.key || '');
                  close();
                }}
              >
                <Thumbnail campaign={applyVariant(c, v)} />
                <b>
                  {v?.key || 'Original'} {v?.locale}
                </b>
                {data && r ? (
                  <>
                    <small>
                      {r.impressions.toLocaleString()} impressions · {r.conversions} conversions
                    </small>
                    <small>
                      CTR {data.ctr} · CPA {data.cpa} · ROAS {data.roas}
                    </small>
                  </>
                ) : (
                  <small>{v?.headline ?? c.shots[0].headline}</small>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}

export function Variants(props: Controls) {
  const { variant, selectVariant, edit, openExport } = props;
  const { c, change } = edit;
  const { client, library, capabilities, confirm, create } = useCreative();
  const { busy, error, run } = useTask();
  const [modal, setModal] = useState<'variants' | 'results' | 'compare' | 'market'>();
  const [locale, setLocale] = useState('');
  const selected = c.variants.find((item) => item.key === variant);
  const index = c.variants.findIndex((item) => item.key === variant);
  const current = c.results.find((item) => item.key === (selected?.key ?? 'Original'));
  const add = (rows: Variant[]) => {
    const keys = new Set(keysOf(edit.latest.current).map((key) => key.toLowerCase()));
    const next = rows.slice(0, 100 - edit.latest.current.variants.length).map((v) => {
      let i = 1,
        key = v.key;
      while (keys.has(key.toLowerCase())) key = v.key.slice(0, 52) + ' ' + ++i;
      keys.add(key.toLowerCase());
      return { ...v, key };
    });
    if (!next.length) return;
    change({ variants: [...edit.latest.current.variants, ...next] });
    selectVariant(next[0].key);
  };
  const localize = () =>
    run(async () => {
      if (
        !(await confirm({
          title: 'Localize the opening and action?',
          body: providerNotice + ' Check any other scenes, voiceover and required disclosure in the target language.',
          yes: 'Generate variant',
        }))
      )
        return;
      const { headline, body, cta } = await client.generateCopy(c, locale.trim());
      add([{ key: locale.trim(), headline, body, cta, locale: locale.trim() }]);
      setLocale('');
    });
  const update = (patch: Partial<Variant>) => {
    change(
      {
        variants: c.variants.map((v, i) => (i === index ? { ...v, ...patch } : v)),
        results: current ? c.results.filter((item) => item !== current) : c.results,
      },
      'variant' + index + Object.keys(patch).join(),
    );
  };
  const remove = async () => {
    if (
      !selected ||
      !(await confirm({
        title: 'Delete ' + selected.key + '?',
        body: 'The variant and its imported results will be removed.',
        yes: 'Delete',
        danger: true,
      }))
    )
      return;
    change({
      variants: c.variants.filter((v) => v !== selected),
      results: c.results.filter((r) => r.key !== selected.key),
    });
    selectVariant('');
  };
  const close = () => setModal(undefined);
  const full = c.variants.length === 100;
  return (
    <div className="vc-stack">
      <div className="vc-row">
        <h2>Variants</h2>
        <small>{c.variants.length} / 100</small>
      </div>
      <p>
        Compare opening messages, or adapt a full ad for a new product. Each has its own link, call to action and
        results.
      </p>
      <Options
        label="Preview"
        value={variant}
        onChange={selectVariant}
        options={[{ id: '', name: 'Original' }, ...c.variants.map((item) => item.key)]}
      />
      {selected && (
        <>
          <div className="vc-row">
            <h3>{selected.key}</h3>
            <IconButton label="Delete variant" icon={Trash2} onClick={() => void remove()} />
          </div>
          {current && <Note>Editing this variant clears its measured results.</Note>}
          <TextField
            label="Variant headline"
            lines={2}
            value={selected.headline}
            onChange={(headline) => update({ headline })}
          />
          <TextField
            label="Variant body"
            lines={3}
            max={280}
            value={selected.body}
            onChange={(body) => update({ body })}
          />
          <TextField label="Variant call to action" max={38} value={selected.cta} onChange={(cta) => update({ cta })} />
          <TextField
            label="Variant destination URL"
            value={selected.url ?? ''}
            type="url"
            placeholder={c.url || 'Use original'}
            max={2048}
            onChange={(url) => update({ url })}
          />
          <TextField
            label="Variant alt text"
            value={selected.alt ?? ''}
            lines={2}
            placeholder={c.alt || 'Use original'}
            max={400}
            onChange={(alt) => update({ alt })}
          />
          <TextField label="Locale" max={24} value={selected.locale} onChange={(locale) => update({ locale })} />
          <Options
            label="Opening visual"
            value={selected.media ?? ''}
            onChange={(media) => update({ media: media || undefined })}
            options={[
              { id: '', name: 'Use original' },
              ...library.assets
                .filter((item) => !item.mime.startsWith('audio/'))
                .map((item) => ({ id: item.id, name: item.name })),
            ]}
          />
          <VariantScenes controls={props} selected={selected} update={update} />
          <button
            type="button"
            className="vc-link"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await edit.save();
                await create(variantDraft(c, selected));
              })
            }
          >
            <CopyPlus size={16} />
            Make a separate campaign
          </button>
        </>
      )}
      <div className="vc-inline">
        <button
          type="button"
          className="vc-btn"
          disabled={full}
          onClick={() =>
            add([
              {
                key: 'V' + (c.variants.length + 1),
                headline: c.shots[0].headline,
                body: c.shots[0].body,
                cta: c.cta,
                locale: '',
              },
            ])
          }
        >
          <Plus size={16} />
          Variant
        </button>
        <button type="button" className="vc-btn" disabled={full} onClick={() => add(hookIdeas(c))}>
          <WandSparkles size={15} />
          Hook ideas
        </button>
      </div>
      <ErrorLine text={error} />
      <button type="button" className="vc-btn" onClick={() => setModal('market')}>
        <Languages size={15} /> Adapt for a market
      </button>
      {capabilities.copy && (
        <details>
          <summary>Translate the opening only</summary>
          <div className="vc-stack">
            <TextField
              label="Language and market"
              value={locale}
              onChange={setLocale}
              placeholder="Spanish, Mexico"
              max={24}
            />
            <button
              type="button"
              className="vc-btn"
              disabled={busy || !locale.trim() || full}
              onClick={() => void localize()}
            >
              {busy ? <Spinner /> : <Languages size={15} />} Generate translation
            </button>
          </div>
        </details>
      )}
      <hr />
      <button type="button" className="vc-btn" onClick={() => setModal('variants')}>
        <Upload size={15} /> Import catalog CSV
      </button>
      <button type="button" className="vc-btn" onClick={() => setModal('results')}>
        <ChartNoAxesCombined size={15} /> Import results
      </button>
      <button type="button" className="vc-btn" onClick={() => setModal('compare')}>
        <Columns2 size={15} />
        Compare creatives
      </button>
      <button type="button" className="vc-link" onClick={openExport}>
        Export variants <ChevronRight size={15} />
      </button>
      {modal === 'market' ? (
        <Localization controls={props} close={close} />
      ) : modal === 'compare' ? (
        <Comparison controls={props} close={close} />
      ) : (
        modal && <BulkDialog controls={props} metrics={modal === 'results'} close={close} />
      )}
    </div>
  );
}
