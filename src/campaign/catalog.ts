import { creativeIntent, readBrief, shortCopy } from './brief';
import {
  defaultKit, emptyCampaign, goalsCTA, GOALS, newShot, readableInk, urlAllowed, type BrandKit,
  type Campaign, type Format, type Illustration, type Kind, type Variant,
} from './model';

export interface Direction {
  industry: string;
  search: string;
  name: string;
  brand: string;
  image: Illustration;
  headline: string;
  body: string;
  cta: string;
  audience: string;
  goal: Campaign['goal'];
  review: string;
  accent: string;
  base: string;
  kind: Kind;
  layout: Campaign['layout'];
  face: BrandKit['face'];
}

function direction(
  industry: string, search: string, name: string, brand: string, image: Illustration,
  headline: string, body: string, cta: string, audience: string, goal: Campaign['goal'], review: string,
  accent: string, base: string, kind: Kind, layout: Campaign['layout'] = 'Cover', face: BrandKit['face'] = 'Modern',
): Direction {
  return { industry, search, name, brand, image, headline, body, cta, audience, goal, review, accent, base, kind, layout, face };
}

export const catalog: Direction[] = [
  direction('Food & beverage', 'drink soda sparkling beverage coffee tea water juice can citrus cola seltzer lemonade chocolate snack cereal dairy bakery yoghurt', 'Citrus splash', 'Zest', 'citrus',
    'Bright by nature.', 'Blood orange with a little fizz.', 'Find a store', 'Sparkling drink fans', 'Sales',
    'Check ingredients, serving sizes and nutrition claims against the label.', '#fff1ce', '#691b09', 'video', 'Cover', 'Display'),
  direction('Beauty & personal care', 'fragrance perfume serum skincare beauty spa hair makeup cosmetics salon', 'Fragrance launch', 'Élan', 'atelier',
    'A softer signature', 'Rose, cedar and a hint of warm skin.', 'Discover Élan', 'Fragrance collectors', 'Sales',
    'Check cosmetic and health claims. Confirm consent for any before and after images.', '#752f29', '#f8e6df', 'still', 'Editorial', 'Classic'),
  direction('Automotive', 'car auto dealer vehicle electric ev suv motor coupe truck automotive', 'Electric reveal', 'Veloce', 'drive',
    'Quiet takes the lead.', 'Meet the Veloce E. An electric grand tourer.', 'Book a test drive', 'Drivers exploring electric cars', 'Bookings',
    'Verify the pictured trim, actual features and any finance or mileage qualifications.', '#f88457', '#101922', 'video', 'Cover'),
  direction('Fashion & apparel', 'fashion summer streetwear clothes apparel sunglasses outerwear jacket clothing clothing brand', 'Summer collection', 'Solstice', 'silk',
    'Sun on repeat', 'The high summer edit, in full color.', 'Shop the edit', 'Style-conscious shoppers', 'Sales',
    'Verify size availability and model releases. Match colors to the real collection.', '#f5fb6b', '#22201e', 'still', 'Poster', 'Display'),
  direction('Technology & electronics', 'headphone electronics laptop phone audio wireless earbud device camera speaker', 'Sound in motion', 'Forma', 'audio',
    'Turn the world down.', 'Wireless headphones for your quiet hours.', 'Explore the set', 'Commuters and creators', 'Traffic',
    'Confirm compatibility, battery tests, included accessories and model versions.', '#c9b6ff', '#1c1532', 'animation', 'Split'),
  direction('Travel & hospitality', 'travel tour hotel holiday trip vacation escape resort rental island coast airbnb cruise beach retreat vacation coastal cottage', 'Coastal escape', 'Lido', 'coast',
    'Take the long way.', 'A week of hidden coves on the coast of Sardinia.', 'Plan your stay', 'Travelers planning a break', 'Bookings',
    'Verify season, availability, mandatory fees and image locations.', '#fff3c8', '#083f44', 'video', 'Cover', 'Classic'),
  direction('Sports & fitness', 'sneaker shoes gear workout trainer fitness running gym sport race athletic shoe activewear', 'Race day', 'Stride', 'pace',
    'Set your own pace.', 'Road shoes for the miles ahead.', 'Shop the drop', 'Runners and training groups', 'Sales',
    'Verify performance claims and athlete permissions. Avoid guaranteed outcomes.', '#daff43', '#061226', 'animation', 'Poster', 'Display'),
  direction('Real estate', 'real estate apartment listing realty property realtor condo house home villa', 'Open house', 'Haven', 'house',
    'Room for more.', 'Tour the courtyard collection this weekend.', 'Book a tour', 'Prospective residents', 'Leads',
    'Verify listing status, image accuracy, price and equal access messaging.', '#ffe1ac', '#3b302b', 'still', 'Editorial', 'Classic'),
  direction('Restaurants', 'restaurant lunch pizza burger meal dinner brunch menu chef cafe diner takeout bakery', 'Limited menu', 'Counter', 'lunch',
    'Lunch is stacked.', 'The double smash is back on the griddle.', 'Order now', 'Local diners', 'Sales',
    'Check menu availability, allergen statements and local pricing.', '#ffe580', '#67170d', 'video', 'Cover', 'Display'),
  direction('Healthcare & life sciences', 'health healthcare clinic care dental dentist hospital medical pharmacy doctor physician patient medicine biotech pharma', 'Patient welcome', 'Willow', 'care',
    'Start with a conversation.', 'Meet the people at your neighborhood clinic.', 'Find a location', 'Visitors looking for care', 'Bookings',
    'Use consented, non-identifying media. Route health claims, indications and risk language to qualified review.', '#0c544a', '#e1f6f1', 'still', 'Split'),
  direction('Professional services', 'agency services law consulting legal accounting lawyer firm audit business consultancy b2b', 'Meet the team', 'Arc Office', 'team',
    'Let’s get to work.', 'Meet the team behind your next project.', 'Get in touch', 'Business decision makers', 'Leads',
    'Review credentials, client permissions and any expected-results language.', '#f3bd87', '#182635', 'still', 'Split'),
  direction('Software & SaaS', 'saas cloud platform tool software productivity crm ai app developer application', 'Product demo', 'Signal', 'platform',
    'One view of the work.', 'Plan, assign and review in a shared workspace.', 'See the demo', 'Teams evaluating new software', 'Leads',
    'Verify feature availability and plan limits. Use sample data in screenshots.', '#adf27c', '#18231e', 'animation', 'Editorial'),
  direction('Retail & e-commerce', 'ecommerce retail shop sale store discount online deal promotion mall', 'Weekend offer', 'Common Goods', 'couture',
    'The weekend edit', 'A fresh selection from the shop floor.', 'Shop now', 'New and returning shoppers', 'Sales',
    'Verify discount math, eligible items, exclusions, stock and offer dates.', '#c2fa67', '#292044', 'animation', 'Cover', 'Display'),
  direction('Financial services', 'bank finance fintech banking money credit card loan investment mortgage financial payments', 'Account introduction', 'Northline', 'finance',
    'See where it goes.', 'Get to know your monthly spending habits.', 'Explore the app', 'People managing a monthly budget', 'Downloads',
    'Review fees, rates, risk and eligibility with a qualified reviewer. Avoid guaranteed returns.', '#83e7c2', '#102833', 'animation', 'Frame'),
  direction('Insurance', 'insurance policy coverage insurer protection premium', 'Coverage comparison', 'Shelter Lane', 'insurance',
    'Know what’s covered.', 'Compare your home coverage options.', 'Request a quote', 'People comparing policies', 'Leads',
    'Review eligibility, exclusions, geography and policy language with the carrier.', '#eccc92', '#1e3544', 'video', 'Split'),
  direction('Education', 'school education learning university course college workshop classes training students', 'Open enrollment', 'Open Field', 'courses',
    'Start a new chapter.', 'Meet the instructors and explore evening courses.', 'Browse courses', 'Adults considering further study', 'Traffic',
    'Verify accreditation, fees and course dates. Do not imply employment outcomes.', '#fcba50', '#172642', 'still', 'Editorial'),
  direction('Media & entertainment', 'event music media entertainment film concert festival tickets theater podcast show', 'Opening night', 'Afterhours', 'cinema',
    'After the sun sets.', 'An evening of independent films under the stars.', 'Get tickets', 'Local film and arts audiences', 'Sales',
    'Verify event times, talent permissions and rights to every excerpt and recording.', '#ffa2dc', '#201433', 'animation', 'Cover', 'Display'),
  direction('Home & interiors', 'interior furniture decor design sofa garden architecture kitchen living', 'Design collection', 'Oak Room', 'lounge',
    'The art of living.', 'Find materials and finishes for your next space.', 'View the collection', 'Homeowners and designers', 'Traffic',
    'Match product finish and dimensions to what ships. Identify visualizations.', '#bd6b4b', '#f8eddc', 'still', 'Editorial', 'Classic'),
  direction('Construction & trades', 'construction contractor plumbing hvac repair roof building trades handyman remodel', 'Local estimate', 'Beam', 'workshop',
    'Plan the next project.', 'Talk to a builder about your renovation.', 'Get an estimate', 'Property owners', 'Leads',
    'Confirm service area, licensing, permit scope and quote terms.', '#ffa144', '#25231c', 'still', 'Split'),
  direction('Manufacturing & industrial', 'factory manufacturing industrial equipment machinery supply parts engineering machinery', 'Product specification', 'Axis Works', 'factory',
    'Built to spec.', 'Check specs, finish and lead time.', 'Request a spec sheet', 'Operations and purchasing teams', 'Leads',
    'Verify tolerances, certifications and safe equipment use in all media.', '#ff863d', '#12212e', 'animation', 'Split', 'Mono'),
  direction('Energy & utilities', 'energy solar energy power wind renewable green utilities climate', 'Energy consultation', 'Sunline', 'solar',
    'Put daylight to work.', 'Explore a rooftop solar assessment.', 'Check availability', 'Property managers', 'Leads',
    'Support environmental comparisons and savings with dated, local assumptions.', '#ffc755', '#0c243a', 'video', 'Frame'),
  direction('Agriculture', 'farm agriculture grow crop seed agriculture field agtech farmer tractor', 'Field day', 'Fieldwork', 'harvest',
    'See it in the field.', 'Join our next grower demonstration.', 'Reserve a place', 'Growers and agronomists', 'Bookings',
    'Confirm location, weather assumptions and regional use restrictions.', '#c5e580', '#1c3929', 'still', 'Frame', 'Classic'),
  direction('Transport & logistics', 'freight logistics shipping courier logistics delivery transport fleet warehouse', 'Route announcement', 'Relay', 'cargo',
    'A new route opens.', 'Check collection times for your next shipment.', 'Plan a delivery', 'Supply chain teams', 'Traffic',
    'Check coverage, cutoff times, weight limits and delivery exceptions.', '#ffac46', '#0e243c', 'animation', 'Cover'),
  direction('Telecommunications', 'telecom broadband internet fiber wifi network mobile plan 5g', 'Service launch', 'Linkwave', 'fiber',
    'A new connection.', 'Find available fiber plans for your address.', 'Check coverage', 'Households comparing plans', 'Leads',
    'Qualify speeds, availability, introductory pricing and commitment periods.', '#6de1ff', '#152455', 'animation', 'Poster'),
  direction('Nonprofit & community', 'nonprofit charity fundraising donate volunteer community foundation cause donation', 'Giving campaign', 'Gather', 'gather',
    'Room at the table.', 'Help fund the next community supper.', 'Give today', 'Potential donors and volunteers', 'Donations',
    'Confirm beneficiary consent, funding use and any matching conditions.', '#ffcda0', '#522938', 'video', 'Cover'),
  direction('Public sector', 'civic city government council public service public sector transit', 'Community notice', 'City Desk', 'civic',
    'Have your say.', 'Join the neighborhood planning meeting.', 'See meeting details', 'Residents', 'Traffic',
    'Check dates, contacts, accessible alternatives and translations.', '#f1de61', '#243d6b', 'still', 'Poster'),
  direction('Recruitment & HR', 'jobs hiring hiring careers recruiter recruitment hr staffing employment', 'Hiring call', 'Good Company', 'talent',
    'Come work with us.', 'Explore open roles and meet the team.', 'View openings', 'Job seekers', 'Recruitment',
    'Review inclusive language, pay ranges, location and hiring requirements.', '#ddd5ff', '#262542', 'video', 'Cover'),
  direction('Pets & veterinary', 'pet pets vet veterinary dog cat animal', 'Practice introduction', 'Tail & Co', 'vet',
    'Meet the care team.', 'Explore our neighborhood veterinary practice.', 'Book a visit', 'Pet owners', 'Bookings',
    'Review veterinary health claims and confirm service availability.', '#ea8462', '#ffecce', 'still', 'Cover', 'Classic'),
  direction('Other', '', 'New campaign', 'Your brand', 'horizon',
    'A fresh perspective.', 'Introduce your next release.', 'Learn more', 'Potential customers', 'Awareness',
    'Verify rights, pricing, claims and the destination before publishing.', '#f1f2ee', '#131416', 'still', 'Cover'),
];

export const industries = catalog.map(item => item.industry).sort((a, b) => a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b));
export const byIndustry = (industry: string) => catalog.find(x => x.industry === industry) ?? catalog[catalog.length - 1];

export function matchIndustry(brief: string): Direction {
  const words = new Set(brief.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  let best = byIndustry('Other');
  let score = 0;
  for (const entry of catalog) {
    const hits = new Set(entry.search.split(' ').filter(Boolean));
    const match = Array.from(hits).reduce((sum, term) => sum + Number(words.has(term) || words.has(term + 's')), 0);
    if (match > score) { best = entry; score = match; }
  }
  return best;
}

// Product facts outrank generic offers and actions such as “find a store”.
// Do not use field names, links or internal instructions as category signals.
export function briefDirection(parsed:ReturnType<typeof readBrief>,product?:string,headline?:string,offer?:string) {
  if(parsed.industry){
    const label=parsed.industry.toLowerCase();
    const known=catalog.find(d=>d.industry.toLowerCase()===label);
    if(known)return known;
    const category=matchIndustry(label);
    if(category.industry!=='Other')return category;
  }
  const primary=matchIndustry(product?.trim()||parsed.product);
  if(primary.industry!=='Other')return primary;
  return matchIndustry([headline||parsed.headline,offer||parsed.offer].filter(Boolean).join(' '));
}

export function storyFor(c: Campaign) {
  const start = c.shots[0];
  const subject = shortCopy(c.product || c.brand.name || c.title,120) || c.brand.name || start.headline;
  // Keep an offer and its qualifications together, even when a scene is resized.
  const feature = start.body.trim();
  const final = feature && feature.length<=120
    ? {headline:feature,body:''}
    : {headline:start.headline,body:feature};
  return [
    { ...start, weight: 4 },
    { ...start, headline: subject || start.headline, body: '', motion: 'Reveal' as const, weight: 4, zoom: Math.min(3, start.zoom * 1.15) },
    { ...start, ...final, motion: 'Type' as const, weight: 3 },
  ];
}

export function fromDirection(item: Direction, kind: Kind = item.kind, format?: Format): Campaign {
  const brand: BrandKit = { ...defaultKit(), name: item.brand, accent: item.accent, base: item.base,
    face: item.face, ink: readableInk(item.base) };
  const c: Campaign = {
    ...emptyCampaign(), title: item.name, industry: item.industry, brand, product: item.brand, audience: item.audience,
    brief: [item.headline, item.body].join(' '), kind, format: format ?? (kind === 'video' ? 'story' : 'square'),
    layout: item.layout, goal: item.goal, cta: item.cta, shots: [newShot(item.headline, item.body, item.image)],
    duration: kind === 'animation' ? 6 : 15, alt: item.brand + ' — ' + item.body, narration: [item.headline, item.body, item.cta].join(' '),
  };
  if (kind === 'video') c.shots = storyFor(c);
  if (kind === 'animation') c.shots[0].motion = item.layout === 'Poster' ? 'Type' : 'Pulse';
  return c;
}

export function fromBrief(input: {
  brief: string; kind: Kind; format: Format; media?: string[]; kit?: BrandKit;
  industry?: string; goal?: Campaign['goal']; product?: string; audience?: string; url?: string;
  advertiser?:string; headline?:string; offer?:string; action?:string; look?:Direction;
}): Campaign {
  const brief = input.brief.trim().slice(0, 4000);
  const parsed = readBrief(brief);
  if(parsed.error)throw new Error(parsed.error);
  const product = input.product?.trim() || parsed.product || input.kit?.name || input.advertiser?.trim() || parsed.advertiser || parsed.headline || '';
  const name = shortCopy(product,130) || (input.url && urlAllowed(input.url)?new URL(input.url).hostname.replace(/^www\./,'').slice(0,110):'New campaign');
  const match = input.industry ? byIndustry(input.industry) : briefDirection(parsed,input.product,input.headline,input.offer);
  const dir = !input.industry&&match.industry==='Other'&&input.look ? input.look:match;
  const draft = fromDirection(input.look??dir, input.kind, input.format);
  const intent=creativeIntent(brief);
  if(input.kind!=='still'&&intent.duration)draft.duration=intent.duration;
  const advertiser = input.advertiser?.trim() || parsed.advertiser || name.split(/\s+/).slice(0,3).join(' ');
  const brand = input.kit ? {...input.kit} : { ...draft.brand, name:advertiser.slice(0,55) };
  if(parsed.disclosure && !brand.locked)brand.disclosure=parsed.disclosure;
  if(parsed.disclosure && brand.locked && brand.disclosure!==parsed.disclosure)
    throw new Error('The required wording conflicts with your locked kit. Choose a matching kit or update the brief.');
  const goal = input.goal ?? parsed.goal ?? dir.goal;
  const headline = input.headline?.trim() || parsed.headline || shortCopy(name,120) || brand.name;
  const offer = input.offer?.trim() || parsed.offer;
  if(offer.length>280 && /[\p{Sc}\p{N}%]/u.test(offer))
    throw new Error('Enter a shorter offer in Brief details so the price and conditions stay together.');
  const body = shortCopy(offer,280) || (name!==headline ? name : '');
  const cta = input.action?.trim() || parsed.action || (input.goal||parsed.goal ? goalsCTA[GOALS.indexOf(goal)] : dir.cta.includes(dir.brand)?goalsCTA[GOALS.indexOf(goal)]:dir.cta);
  const image=input.look?.image??(['citrus','atelier','plain'].includes(dir.image)?'abstract':dir.image);
  const shot = newShot(headline, body, input.media?.[0] || image);
  const result: Campaign = {
    ...draft, brief, industry:dir.industry, title:shortCopy(name,120)||brand.name, product:name, brand,
    audience: (input.audience?.trim()||parsed.audience||dir.audience).slice(0,200),
    goal,url:input.url?.trim() || parsed.url, cta,
    alt:[name,body!==name&&body].filter(Boolean).join(' — ').slice(0,400),
    shots:[shot], narration:[...new Set([headline,body,cta].filter(Boolean))].map(line=>/[.!?]$/.test(line)?line:line+'.').join(' '),
  };
  if (input.kind === 'video') result.shots = storyFor(result);
  if (input.kind === 'animation') result.shots[0].motion = 'Type';
  if (input.media?.length && input.kind !== 'still') {
    const assets = input.media.slice(0, 12);
    const count = Math.max(assets.length, result.shots.length);
    const shots = result.shots;
    result.shots = Array.from({length: count}, (_, i) => ({
      ...(shots[i] ?? newShot(name)), media: assets[i % assets.length],
    }));
  }
  return result;
}

export function hookIdeas(c: Campaign): Variant[] {
  const item = byIndustry(c.industry);
  const name = c.product || c.brand.name || c.title;
  const original = c.shots[0];
  const angles = [
    [item.headline, 'Industry'],
    ['Meet ' + name + '.', 'Introduction'],
    ['Ready for ' + name + '?', 'Question'],
    [c.cta + ' with ' + name, 'Action'],
  ];
  return angles.filter(([headline]) => headline !== original.headline).map(([headline, key]) => ({
    key, headline: headline.slice(0, 120), body: original.body, cta: c.cta, locale: '',
  }));
}
