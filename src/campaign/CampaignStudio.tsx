import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Bell, BriefcaseBusiness, CalendarDays, ChartNoAxesCombined, Check, ChevronRight, CircleHelp, Clapperboard, Command, FileVideo, FolderOpen, Images, LayoutGrid, LogIn, LogOut, MessageSquareText, PanelLeftClose, PanelLeftOpen, Radio, Search, Send, Settings2, ShieldCheck, Sparkles, Upload, UserCircle2, X, type LucideIcon } from 'lucide-react';
import { CampaignClient, messageOf, noProviders, type Review } from './client';
import { emptyLibrary, type Library, type Project, type Asset, type Campaign, campaignSchema, templateContent, kitSchema, type Kit, type BrandKit } from './model';
import { type Creative, type Page, type Production, Studio, useCreative } from './studio';
import { ErrorLine, IconButton, Modal, Spinner, useStudioTheme, Verio } from './common';
import { Create, Templates } from './Create';
import { GuestImport } from './Transfer';
import { Brands } from './Brand';
import { Campaigns, MediaLibrary } from './Library';
import { catalog } from './catalog';
import { useComposer } from './useComposer';
import { Reviews } from './Reviews';
import { Distribution, Guide } from './Distribution';
import './studio.css';

const Editor = lazy(() => import('./Editor'));

const pages: Record<Page, { name: string; icon: LucideIcon }> = {
  create:{name:'Create', icon:Sparkles}, campaigns:{name:'Campaigns', icon:FolderOpen}, templates:{name:'Templates', icon:LayoutGrid},
  media:{name:'Media library', icon:Images}, brands:{name:'Brand kits', icon:BriefcaseBusiness}, reviews:{name:'Reviews', icon:MessageSquareText},
  publish:{name:'Publish', icon:Send}, help:{name:'Help & shortcuts', icon:CircleHelp},
};
const navigation: Page[] = ['create','campaigns','templates','media','brands','reviews'];
const routes = () => {
  const hash = window.location.hash.slice(1);
  const id = /^campaign\/([0-9a-f-]+)$/i.exec(hash)?.[1];
  const page = Object.hasOwn(pages,hash) ? hash as Page : id ? 'campaigns' : 'create';
  return { page, id };
};
const toHash = (page: Page, id?: string) => '#' + (id ? 'campaign/' + id : page);

function Lookup({ close }: { close: () => void }) {
  const { library, open, go, create, production, signIn, composer } = useCreative();
  const [search, setSearch] = useState('');
  const [selected,setSelected] = useState(0);
  const [error,setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const entries = [
    ...library.campaigns.map(d => ({ title:d.content.title || 'Untitled campaign', type:'Campaign', icon:FolderOpen, action:() => open(d) })),
    ...(Object.entries(pages) as [Page, typeof pages[Page]][]).map(([id,p]) => ({ title:p.name,type:'Go to',icon:p.icon,action:() => go(id) })),
    { title:'Video production', type:'Open', icon:Clapperboard, action:() => production ? production.open('home') : signIn() },
    { title:'Upload a finished video', type:'Open', icon:Upload, action:() => production ? production.upload() : go('publish') },
    ...library.templates.map(doc=>({title:doc.content.title,type:'My template',icon:LayoutGrid,action:()=>create(templateContent(doc.content))})),
    ...catalog.map(item => ({ title:item.name, type:item.industry, icon:LayoutGrid, action:() => composer.launch({...item,kind:composer.selectKind(item,'all')}) })),
  ].filter(item => (item.title + ' ' + item.type).toLowerCase().includes(search.trim().toLowerCase()));
  useEffect(() => { ref.current?.children[selected]?.scrollIntoView({block:'nearest'}); },[selected]);
  const pick = async (i: number) => {
    try { if (entries[i]) { await entries[i].action(); close(); } } catch(e) { setError(messageOf(e)); }
  };
  return <Modal title="Search Verio" onClose={close}>
    <div className="vc-stack">
      <label className="vc-search"><Search size={17}/><input data-initial-focus type="search" value={search} placeholder="Campaigns, templates and tools" aria-label="Search Verio"
        onChange={e => { setSearch(e.target.value); setSelected(0); }} onKeyDown={e => {
          if (e.key === 'Escape') { e.preventDefault(); close(); return; }
          if (e.key === 'Enter') { e.preventDefault(); void pick(selected); }
          if (['ArrowUp','ArrowDown'].includes(e.key)) {
            e.preventDefault();setSelected(n => Math.max(0,Math.min(entries.length-1,n + (e.key === 'ArrowUp' ? -1 : 1))));
          }
        }}/></label>
      <ErrorLine text={error}/>
      {!entries.length && <p>No results for “{search}”.</p>}
      <div className="vc-options" ref={ref}>{entries.map(({title,icon:Icon,type},i) =>
        <button type="button" key={i} className={selected === i ? 'is-selected' : ''} onClick={() => void pick(i)}><Icon size={17}/>{title}<small>{type}</small></button>)}</div>
    </div>
  </Modal>;
}

function Shell({ children }: { children: ReactNode }) {
  const { page, go, production, reviews, refreshReviews, signIn, toast } = useCreative();
  const { switcher } = useStudioTheme();
  const [collapsed,setCollapsed] = useState(false);
  const [search, setSearch] = useState(false);
  const [account, setAccount] = useState(false);
  const [video, setVideo] = useState(false);
  const user = production?.user;
  const unread = reviews.filter(r => !r.outgoing && !r.outdated && !r.decision).length;
  const initials = (user?.displayName || user?.email || '').split(/[ .@]/).slice(0,2).map(w => w[0]).join('').toUpperCase();
  useEffect(() => {
    if (page === 'reviews') void refreshReviews().catch(e => toast(messageOf(e),true));
    window.scrollTo(0,0);
    document.title = pages[page].name + ' · Verio';
  },[page]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
        e.preventDefault(); setSearch(true);
      }
    };
    window.addEventListener('keydown',keys);
    return () => window.removeEventListener('keydown',keys);
  },[]);
  const link = (id: Page) => {
    const { name, icon:Icon } = pages[id];
    return <button type="button" title={name} aria-label={name} key={id} className="vc-nav-item" aria-current={page === id ? 'page' : undefined}
      onClick={() => {go(id);}}><Icon size={18}/><span>{name}</span>{id === 'reviews' && unread > 0 && <b>{unread}</b>}</button>;
  };
  const extra = (Icon: LucideIcon, label: string, action: () => void, more = false) =>
    <button type="button" className="vc-nav-item" aria-label={label} title={label} onClick={() => {action();}}>
      <Icon size={18}/><span>{label}</span>{more && <ChevronRight className="vc-end" size={15}/>}</button>;
  const sidebar = <div className="vc-nav-content">
    <div className="vc-logobar"><button type="button" onClick={() => { go('create'); }} aria-label="Verio home"><Verio/></button></div>
    <nav aria-label="Creative tools">
      <p>Workspace</p>
      {navigation.map(link)}
      <p>Distribution</p>
      {link('publish')}
      {extra(CalendarDays,'Schedule',() => production ? production.open('calendar') : go('publish'))}
      {extra(ChartNoAxesCombined,'Analytics',() => production ? production.open('analytics') : go('publish'))}
      <p>Production</p>
      {extra(Clapperboard,'Video studio',() => setVideo(true),true)}
      {extra(FileVideo,'Video catalogue',() => production ? production.open('catalogue') : go('publish'))}
    </nav>
    <div className="vc-nav-bottom">
      {link('help')}
      {production ? <button type="button" className="vc-user" title={user?.displayName || user?.email} onClick={() => { setAccount(true); }}>
        <i className="sr-only">Account: </i><b>{initials}</b><span>{user?.displayName || user?.email}<small>{user?.role === 'admin' ? 'Administrator' : 'Editor'}</small></span><Settings2 size={17}/></button> :
        <button type="button" className="vc-user" onClick={signIn} title="Sign in"><UserCircle2 size={24}/><span>Guest workspace<small>In this tab only</small></span><LogIn size={16}/></button>}
    </div>
  </div>;
  return <div className={'vc-shell' + (collapsed ? ' vc-collapsed' : '')}>
    <a className="skip-link" href="#creative-main" onClick={e => {e.preventDefault(); document.getElementById('creative-main')?.focus();}}>Skip to main content</a>
    <aside className="vc-nav">{sidebar}</aside>
    <div className="vc-body">
      <header className="vc-top">
        <IconButton icon={collapsed ? PanelLeftOpen : PanelLeftClose} label={collapsed ? 'Expand navigation' : 'Collapse navigation'} onClick={() => setCollapsed(!collapsed)}/>
        <span className="vc-crumb">Workspace <ChevronRight size={13}/><b>{pages[page].name}</b></span>
        <div className="vc-right">
          <button type="button" className="vc-search-trigger" title="Search workspace" aria-keyshortcuts="Control+k Meta+k" onClick={() => setSearch(true)}>
            <Search size={16}/><span>Search</span><kbd><Command size={11}/> K</kbd>
          </button>
          {switcher}
          {production ? <>
            <IconButton icon={Bell} label={'Reviews' + (unread ? ' · ' + unread + ' pending' : '')} onClick={() => go('reviews')}>{!!unread && <i/>}</IconButton>
            <button type="button" className="vc-btn vc-top-action" onClick={() => go('publish')}><Send size={15}/>Publish</button>
          </> : <button type="button" className="vc-btn vc-top-action" onClick={signIn}>Sign in <ArrowRight size={15}/></button>}
        </div>
      </header>
      <main id="creative-main" tabIndex={-1} className="vc-content">{children}</main>
    </div>
    {search && <Lookup close={() => setSearch(false)}/>}
    {account && production && <Modal title="Your account" compact onClose={() => setAccount(false)}>
      <div className="vc-stack">
        <p>{user?.email}</p>
        <div className="vc-options">
          <button type="button" onClick={production.account}><UserCircle2 size={17}/>Account settings</button>
          {production.channels && <button type="button" onClick={production.channels}><Radio size={17}/>Publishing connections</button>}
          {production.admin && <button type="button" onClick={production.admin}><ShieldCheck size={17}/>Administration</button>}
          <button type="button" onClick={() => {setAccount(false); void production.signOut().catch(e => toast(messageOf(e),true));}}><LogOut size={17}/>Sign out</button>
        </div>
      </div>
    </Modal>}
    {video && <Modal title="Video studio" onClose={() => setVideo(false)}>
      <div className="vc-stack">
        <p>Use the full production workflow for a script, storyboard, voiceover, generated footage and a quality-checked master.</p>
        {production ? <div className="vc-options">
          {([['home','Production dashboard'],[1,'Topics and briefs'],[2,'Script writer'],[3,'Storyboard'],[4,'Video producer'],[5,'Publisher'],['playbook','Playbook']] as const)
            .map(([stage,name]) => <button key={stage} type="button" onClick={() => production.open(stage)}><Clapperboard size={17}/>{name}<small><ChevronRight size={15}/></small></button>)}
        </div> : <button type="button" className="vc-btn vc-primary" onClick={signIn}>Sign in for production <ArrowRight size={16}/></button>}
      </div>
    </Modal>}
  </div>;
}

type Prompt = Parameters<Creative['confirm']>[0] & { resolve: (value: boolean) => void };
export default function CampaignStudio({ production }: { production?: Production }) {
  const [client] = useState(() => new CampaignClient(!!production));
  const [library,setLibrary] = useState<Library>(emptyLibrary);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [capabilities, setCapabilities] = useState(noProviders);
  const [status, setStatus] = useState<'loading'|'ready'|'failed'>('loading');
  const [problem, setProblem] = useState('');
  const [route,setRoute] = useState(routes);
  const [notice, setNotice] = useState<{ message:string; error:boolean }>();
  const [prompt, setPrompt] = useState<Prompt>();
  const flush = useRef<(() => Promise<void>) | null>(null);
  const { dark } = useStudioTheme();
  const { page,id } = route;
  const project = library.campaigns.find(doc => doc.id === id);
  const toast = (message: string, error = false) => setNotice({message,error});
  const confirm: Creative['confirm'] = opts => new Promise(resolve => setPrompt({...opts, resolve}));
  const refreshReviews = async () => setReviews(await client.reviews());
  const load = async () => {
    setStatus('loading');
    try {
      const {capabilities,...data} = await client.load();
      setLibrary(data); setCapabilities(capabilities); setStatus('ready');
      void refreshReviews().catch(e => toast(messageOf(e),true));
    } catch(e) { setProblem(messageOf(e)); setStatus('failed'); }
  };
  useEffect(() => { void load(); return () => client.dispose(); },[client]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined),notice.error ? 9000 : 3500);
    return () => clearTimeout(timer);
  },[notice]);
  const navigate = (page: Page, id?: string) => {
    const hash = toHash(page,id);
    if (location.hash !== hash) history.pushState(null,'',hash);
    setRoute({page,id});
  };
  useEffect(() => {
    const back = async () => {
      const next = routes();
      try { await flush.current?.(); setRoute(next); }
      catch (err) { history.replaceState(null,'',toHash(page,id)); toast(messageOf(err),true); }
    };
    window.addEventListener('hashchange',back);
    return () => window.removeEventListener('hashchange',back);
  },[page,id]);
  const go = (page: Page) => navigate(page);
  const open = (doc: Project) => navigate('campaigns', doc.id);
  const saved = (doc: Project) => setLibrary(prev => ({ ...prev, campaigns:[doc,...prev.campaigns.filter(d => d.id !== doc.id)] }));
  const create = async (campaign: Campaign) => {
    const valid = campaignSchema.safeParse(campaign);
    if (!valid.success) throw new Error('Check your brief and shorten the ' + valid.error.issues[0].path.join(' ') + '.');
    const doc = await client.save(crypto.randomUUID(),valid.data,0);
    saved(doc); open(doc);
  };
  const composer=useComposer(library,create);
  const saveTemplate = async (campaign:Campaign) => {
    const content = templateContent(campaignSchema.parse(campaign));
    if (!content.title) throw new Error('Give the template a name.');
    const doc=await client.saveTemplate(content);
    setLibrary(prev=>({...prev,templates:[doc,...prev.templates]}));
    toast('Saved to My templates.');
  };
  const saveKit = async (kit: BrandKit, previous?: Kit) => {
    const doc = await client.save(previous?.id ?? crypto.randomUUID(),kitSchema.parse(kit),previous?.revision ?? 0);
    setLibrary(prev => ({ ...prev, brands:[doc,...prev.brands.filter(k => k.id !== doc.id)] }));
    toast('Brand kit saved.');
  };
  const remove = async (doc: Project|Kit) => {
    const template = library.templates.some(t=>t.id===doc.id);
    const campaign = 'title' in doc.content;
    if (!await confirm({title:'Delete ' + (template ? 'template' : campaign ? 'campaign' : 'brand kit') + '?',yes:'Delete',danger:true,
      body:template?'Existing campaigns and media will stay in your library.':campaign ? 'The design, its reviews and saved versions will be removed. Media, video productions and published posts stay intact.' :
        'Existing campaigns will keep their brand settings.'})) return;
    await client.remove(doc);
    if(doc.id===composer.draft.kitId)composer.patch({kitId:''});
    setLibrary(prev => ({...prev, campaigns:prev.campaigns.filter(d => d.id !== doc.id),templates:prev.templates.filter(d=>d.id!==doc.id),brands:prev.brands.filter(d => d.id !== doc.id)}));
    setReviews(prev => prev.filter(r => r.documentId !== doc.id));
    toast(template?'Template deleted.':campaign ? 'Campaign deleted.' : 'Brand kit deleted.');
  };
  const addAsset = (item: Asset) => setLibrary(prev => ({ ...prev, assets:[item,...prev.assets.filter(a => a.id !== item.id)] }));
  const upload = async (files: File[]) => {
    const result: Asset[] = [];
    for (const file of files) {
      const item = await client.upload(file);
      addAsset(item); result.push(item);
    }
    return result;
  };
  const removeAsset = async (asset: Asset) => {
    if (!await confirm({title:'Delete media?',body:asset.name + ' will be removed from this library.',yes:'Delete',danger:true})) return;
    await client.removeAsset(asset.id);
    if(composer.draft.media.includes(asset.id))composer.patch({media:composer.draft.media.filter(id=>id!==asset.id)});
    setLibrary(prev => ({ ...prev, assets:prev.assets.filter(a => a.id !== asset.id) }));
    toast('Media deleted.');
  };
  const signIn = async () => {
    if ((composer.hasContent || library.campaigns.length || library.templates.length || library.brands.length || library.assets.length) && !await confirm({ title:'Leave the guest workspace?',
      body:'Signing in clears temporary work in this tab. Download any designs you want to keep before leaving.',yes:'Continue to sign in'})) return;
    location.assign('/studio');
  };
  const respond = (value: boolean) => { prompt?.resolve(value); setPrompt(undefined); };
  const views: Record<Page,ReactNode> = {create:<Create/>, campaigns:<Campaigns/>, media:<MediaLibrary/>, brands:<Brands/>, templates:<Templates/>,
    reviews:<Reviews/>,publish:<Distribution/>, help:<Guide/>};
  const loading = <div className="vc-loading"><Spinner label="Opening Verio…"/></div>;
  return <Studio.Provider value={{ client, production, page, composer, library, reviews, capabilities, go, open, create, saved, saveTemplate, saveKit, remove,
    addAsset, upload, removeAsset, refreshReviews, toast, signIn, confirm }}>
    <div className={'vc' + (dark ? ' vc-dark' : ' vc-light')}>
      {project && status === 'ready' ? <Suspense fallback={loading}><Editor key={project.id} project={project} flush={flush}/></Suspense> :
        <Shell>
          {production?.syncNotice && <ErrorLine text={production.syncNotice}/>}
          {status === 'loading' ? loading : status === 'failed' ? <div className="vc-stack"><ErrorLine text={problem}/>
            <button type="button" className="vc-btn" onClick={() => void load()}>Retry</button></div> : <>
            {id && <ErrorLine text="This campaign is unavailable in your workspace."/>}{views[page]}
          </>}
        </Shell>}
      {status==='ready' && <GuestImport/>}
      {notice && <div role={notice.error ? 'alert' : 'status'} className={'vc-toast' + (notice.error ? ' vc-problem' : '')}>
        {!notice.error && <Check size={17}/>} {notice.message}<IconButton icon={X} label="Dismiss message" onClick={() => setNotice(undefined)}/>
      </div>}
      {prompt && <Modal title={prompt.title} compact onClose={() => respond(false)}>
        <div className="vc-stack"><p>{prompt.body}</p>
          <div className="vc-actions"><button type="button" className="vc-btn" onClick={() => respond(false)}>Cancel</button>
            <button type="button" className={'vc-btn ' + (prompt.danger ? 'vc-danger' : 'vc-primary')} onClick={() => respond(true)}>{prompt.yes}</button></div>
        </div>
      </Modal>}
    </div>
  </Studio.Provider>;
}
