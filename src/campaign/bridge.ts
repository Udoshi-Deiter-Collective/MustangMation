import { reserveWorkspaceId, uploadExternalVideo } from '../utils/apiClient';
import { formatTopicCode } from '../utils/taxonomy';
import type { ExternalUploadCompletion } from '../components/UploadVideoModal';
import type { PublishPlatformId } from '../types/admin';
import { campaignCopy, type Campaign, type Project } from './model';
import type { PipelineWorkspaceState } from '../types/pipeline';
import type { Production } from './studio';
import { AD_BRIEF_PREFIX, REQUIRED_LINE } from './direction';

export function productionBrief(c: Campaign) {
  const { brand } = c;
  const sceneCopy = c.shots.map((s,i) => `${i+1}. ${s.headline} ${s.body}`).join('\n');
  const facts = [
    AD_BRIEF_PREFIX + c.title.replace(/[\r\n]+/g,' '),
    REQUIRED_LINE + JSON.stringify(brand.disclosure),
    'Brand and product · ' + [brand.name,c.product].filter(Boolean).join(' / '),
    'Audience · ' + c.audience,
    c.market && 'Language and market · ' + c.market,
    'Industry · ' + c.industry,
    'Goal · ' + c.goal,
    'Voice · ' + brand.tone,
    'Action · ' + c.cta,
    brand.avoid && 'Avoid · ' + brand.avoid,
    c.url && 'Destination · ' + c.url,
    'Current wording takes priority over the original request. Scene copy',
    sceneCopy,
    'Original request · ' + c.brief,
  ].filter(Boolean).join('\n');
  const notes = [
    'Creative direction for the advertiser. Preserve supplied product details and spellings.',
    facts,
    'Visual style · ' + c.layout + ', ' + brand.face + ', colors ' + [brand.accent,brand.base,brand.ink].join(', '),
    c.narration && 'Narration draft · ' + c.narration,
  ].filter(Boolean).join('\n');
  return { learningPearl:facts.slice(0,4000),notes:notes.slice(0,32000) };
}

export function linkedMasters(workspace: PipelineWorkspaceState) {
  const masters: Production['masters'] = {};
  for (const run of Object.values(workspace.runs)) {
    const report = run.stage4?.masterRender?.report;
    const spec = report?.campaign;
    if (!spec || !report || !workspace.topics.some(t => t.id === run.topicId && !t.archived)) continue;
    if (masters[spec.id]?.revision > spec.revision) continue;
    masters[spec.id] = { topic:run.topicId, revision:spec.revision, passed:report.passedAllHardChecks };
  }
  return masters;
}

export async function prepareMaster(
  doc: Project, file: File, destinations: PublishPlatformId[], signal: AbortSignal, pillarId:number,
): Promise<ExternalUploadCompletion> {
  if (!doc.approved || doc.content.format !== 'story' || doc.content.kind === 'still')
    throw new Error('Choose an approved vertical video or animation first.');
  const reservation = await reserveWorkspaceId('topic');
  signal.throwIfAborted();
  const topicCode = reservation.topicCode ?? formatTopicCode(reservation.id);
  const sourceTool = 'Verio · campaign v' + doc.revision;
  const { masterRender,detectedFormat } = await uploadExternalVideo({
    file, topicCode, format:'auto', normalize:false, sourceTool, signal,
    campaign:{ id:doc.id,revision:doc.revision },
  });
  return {
    mode:'new',topicId:reservation.id,topicCode,sourceTool,initTelemetry:true,destinations,
    newTopic:{ id:reservation.id,topicCode,pillarId,title:doc.content.title,learningPearl:campaignCopy(doc.content).slice(0,4000) },
    detectedFormat,masterRender,
  };
}
