// Newsletter — the building blocks and the ready-made email formats.
// The server (staff-api/newsletter.php → nlRenderBlock) draws each block type as
// email-safe HTML; the fields here must match what it reads.
//
// Fill-in fields work in any text: {{first_name|there}}, {{points}}, {{store_name}},
// {{store_phone}}, {{store_address}}, {{today}}.

export const newId = () => 'b' + Math.random().toString(36).slice(2, 10)

export const BLOCK_TYPES = {
  header:    { label: 'Header', hint: 'Store logo + menu links', icon: '🏪', defaults: { tagline: '', hideLogo: false, hideNav: false } },
  banner:    { label: 'Banner strip', hint: 'One short line in color — deadline, free delivery…', icon: '📣', defaults: { text: 'Deals end Sunday!', url: '', bg: '' } },
  hero:      { label: 'Big headline', hint: 'Picture, headline, short text and a button', icon: '✨', defaults: { eyebrow: '', headline: 'Your headline here', text: '', buttonText: 'Shop the deals', buttonUrl: '', image: '', imageAlt: '', bg: '#ffffff', align: 'center' } },
  coupon:    { label: 'Coupon / offer', hint: '$ off, code, minimum, end date', icon: '🎟️', defaults: { amount: '$5 OFF', headline: 'your order of $40 or more', details: '', code: '', instore: 'Show this email at the register.', expires: '', buttonText: '', buttonUrl: '' } },
  text:      { label: 'Text', hint: 'Paragraphs, **bold**, [links](https://…), - lists', icon: '📝', defaults: { heading: '', body: '', align: 'left' } },
  products:  { label: 'Products', hint: 'Product cards with POS prices, was/now, badges', icon: '🛒', defaults: { heading: 'This week’s picks', subheading: '', columns: 2, items: [], buttonText: '', buttonUrl: '', hideSavings: false } },
  tiles:     { label: 'Link tiles', hint: 'Price ranges or departments', icon: '🔲', defaults: { heading: 'Shop by price', columns: 2, items: [] } },
  image:     { label: 'Picture', hint: 'A full-width photo with a link', icon: '🖼️', defaults: { image: '', alt: '', url: '', caption: '' } },
  button:    { label: 'Button', hint: 'One clear call to action', icon: '🔘', defaults: { text: 'Shop now', url: '', align: 'center', color: '' } },
  wallet:    { label: 'Wallet card', hint: 'their own Add to Apple / Google Wallet buttons', icon: '💳', defaults: { heading: 'Your rewards card, on your phone', text: 'Add your {{store_name}} card to Apple Wallet or Google Wallet. Show it at checkout — your points update by themselves.' } },
  feedback:  { label: 'Feedback / rating', hint: '1–5 stars — results show in the report', icon: '⭐', defaults: { heading: 'How did we do?', question: 'How was your last visit to {{store_name}}?', style: 'stars', lowLabel: 'Not good', highLabel: 'Excellent', note: '' } },
  social:    { label: 'Follow us', hint: 'Links set in Newsletter → Settings', icon: '👍', defaults: { heading: 'Follow us for daily deals' } },
  divider:   { label: 'Line', hint: 'A thin divider', icon: '➖', defaults: {} },
  spacer:    { label: 'Space', hint: 'Empty space', icon: '↕️', defaults: { size: 24 } },
  fineprint: { label: 'Fine print', hint: 'Offer rules, small text', icon: '🔍', defaults: { text: '' } },
}

export function makeBlock(type, fields = {}) {
  return { id: newId(), type, ...structuredClone(BLOCK_TYPES[type].defaults), ...fields }
}

export const FIELD_TAGS = [
  { tag: '{{first_name|there}}', label: 'First name' },
  { tag: '{{points}}', label: 'Loyalty points' },
  { tag: '{{store_name}}', label: 'Store name' },
  { tag: '{{store_phone}}', label: 'Store phone' },
  { tag: '{{today}}', label: 'Today’s date' },
]

export const BADGES = ['', 'Price drop', 'Sale', 'Clearance', 'New', 'Fresh', 'Best seller', 'Limited time', 'Buy 2 save']

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const inDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d) }
const nextSunday = () => { const d = new Date(); d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7)); return d }
const shortDate = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

export const PRICE_TILES = shop => [
  { label: '$2 & under', sub: 'Everyday basics', url: shop, bg: '#e8f2ea' },
  { label: '$5 & under', sub: 'Pantry favorites', url: shop, bg: '#fdf0e6' },
  { label: '$10 & under', sub: 'Family size', url: shop, bg: '#eaf0fb' },
  { label: '$20 & under', sub: 'Stock up', url: shop, bg: '#f6ecf7' },
]
export const DEPT_TILES = shop => [
  { label: 'Fresh produce', url: shop, bg: '#e8f2ea' },
  { label: 'Meat & poultry', url: shop, bg: '#fbe9e7' },
  { label: 'Bakery', url: shop, bg: '#fdf3e1' },
  { label: 'Spices & pantry', url: shop, bg: '#f3ece4' },
]

// Each format = a ready-made email. autoFill: 'drops' | 'sales' fills the products block
// from Newsletter → Price drops when the email is created.
export const FORMATS = [
  {
    id: 'weekly', name: 'Weekly deals', emoji: '🗓️', autoFill: 'sales',
    description: 'Your regular newsletter: one headline deal, a grid of this week’s sale items, price ranges and one button.',
    like: 'Walmart “Rollback & more”',
    build: s => {
      const sun = nextSunday()
      return {
        subject: `This week’s deals are in — ends ${sun.toLocaleDateString('en-US', { weekday: 'long' })}`,
        preheader: `Fresh prices through ${shortDate(sun)}. Plus new arrivals inside.`,
        blocks: [
          makeBlock('header', { tagline: 'Save more on the foods you love' }),
          makeBlock('banner', { text: `Weekly deals · now through ${shortDate(sun)}`, bg: s.brandColor }),
          makeBlock('hero', { eyebrow: 'This week only', headline: 'Fresh deals for your week, {{first_name|neighbor}}', text: 'Our best prices on the things you buy most — in store and online while supplies last.', buttonText: 'See all deals', buttonUrl: s.shopUrl }),
          makeBlock('products', { heading: 'This week’s picks', subheading: 'Prices good while supplies last', columns: 3, items: [], buttonText: 'Shop all deals', buttonUrl: s.shopUrl }),
          makeBlock('tiles', { heading: 'Low prices for every basket', columns: 2, items: PRICE_TILES(s.shopUrl) }),
          makeBlock('social'),
          makeBlock('fineprint', { text: 'Prices good through ' + sun.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) + ' or while supplies last. We reserve the right to limit quantities.' }),
        ],
      }
    },
  },
  {
    id: 'price_drop', name: 'Price drop alert', emoji: '⬇️', autoFill: 'drops',
    description: 'Lower prices from Markt POS, filled in for you, each card showing was / now and how much they save.',
    like: 'Price drop email',
    build: s => ({
      subject: 'Price drop! Lower prices on items you love',
      preheader: 'We just lowered prices — see what’s cheaper this week.',
      blocks: [
        makeBlock('header'),
        makeBlock('banner', { text: '⬇ New lower prices', bg: s.accentColor }),
        makeBlock('hero', { headline: 'We just dropped our prices', text: 'Same great products, lower prices at the register. Here’s what’s cheaper now:', buttonText: '', buttonUrl: '' }),
        makeBlock('products', { heading: '', columns: 2, items: [], buttonText: 'Shop price drops', buttonUrl: s.shopUrl }),
        makeBlock('button', { text: 'Get directions to the store', url: s.mapsUrl }),
        makeBlock('fineprint', { text: 'New prices are already in the register. Prices and availability may change.' }),
      ],
    }),
  },
  {
    id: 'coupon', name: 'Coupon / special offer', emoji: '🎟️',
    description: '“$X off with code” — big offer box with code, minimum order and a real end date, plus a few products.',
    like: 'Walmart “$15 OFF: a special offer, for you!”',
    build: s => ({
      subject: '$5 OFF: a special offer, just for you',
      preheader: 'Use it on your next order of $40 or more — ends in 2 weeks.',
      blocks: [
        makeBlock('header'),
        makeBlock('hero', { eyebrow: 'Just for you', headline: 'A special offer, {{first_name|friend}}', text: 'Thanks for shopping with us. Here’s a little something for your next visit.', buttonText: '', buttonUrl: '' }),
        makeBlock('coupon', { amount: '$5 OFF', headline: 'your order of $40 or more', details: 'In store or online', code: 'SAVE5', expires: inDays(14), buttonText: 'Shop now', buttonUrl: s.shopUrl }),
        makeBlock('products', { heading: 'Great ways to use it', columns: 3, items: [] }),
        makeBlock('fineprint', { text: 'Get $5 off a purchase of $40 or more before tax. One per customer. Not valid with other offers, on gift cards, tobacco or lottery. Must show this email or use the code at checkout. Ends on the date shown.' }),
      ],
    }),
  },
  {
    id: 'clearance', name: 'Clearance / flash sale', emoji: '⚡',
    description: 'Urgent and short: “Quick, it’s clearance!” banner, big prices, price ranges, one deadline.',
    like: 'Walmart “Quick, it’s clearance!”',
    build: s => ({
      subject: 'Quick, it’s clearance! Big savings inside',
      preheader: 'Once it’s gone, it’s gone — while supplies last.',
      blocks: [
        makeBlock('header'),
        makeBlock('banner', { text: 'Hurry — while supplies last', bg: s.accentColor }),
        makeBlock('hero', { eyebrow: 'Clearance', headline: 'These savings? Big.', text: 'We’re making room for new arrivals. Grab them before they’re gone.', buttonText: 'Shop clearance', buttonUrl: s.shopUrl, bg: '#7a1f1f' }),
        makeBlock('products', { heading: 'On clearance now', columns: 2, items: [] }),
        makeBlock('tiles', { heading: 'Low prices for all', columns: 2, items: PRICE_TILES(s.shopUrl) }),
        makeBlock('fineprint', { text: 'Clearance items are limited to stock on hand. No rain checks.' }),
      ],
    }),
  },
  {
    id: 'seasonal', name: 'Seasonal / holiday', emoji: '🌙',
    description: 'A big seasonal picture, department tiles, featured products and a recipe idea (Ramadan, Eid, Thanksgiving, summer BBQ…).',
    like: 'Walmart “Spring, is that you?”',
    build: s => ({
      subject: 'Get ready for the holidays — everything in one place',
      preheader: 'Holiday favorites, family packs and a recipe to try.',
      blocks: [
        makeBlock('header'),
        makeBlock('hero', { eyebrow: 'Holiday shop', headline: 'Everything for your holiday table', text: 'Dates, sweets, rice, fresh halal meat and all the spices — under one roof.', buttonText: 'Shop the holiday', buttonUrl: s.shopUrl, image: '', imageAlt: 'Holiday table' }),
        makeBlock('tiles', { heading: 'Shop by department', columns: 2, items: DEPT_TILES(s.shopUrl) }),
        makeBlock('products', { heading: 'Holiday favorites', columns: 3, items: [] }),
        makeBlock('text', { heading: 'Recipe idea', body: 'Try something new this week:\n- Ingredient one\n- Ingredient two\n- Ingredient three\n\nAsk our team where to find anything.' }),
        makeBlock('social'),
      ],
    }),
  },
  {
    id: 'new_arrivals', name: 'New arrivals', emoji: '🆕',
    description: 'Show what just came in — product cards with a “New” badge and new brands.',
    like: 'Walmart “New from top brands”',
    build: s => ({
      subject: 'Just landed: new arrivals on our shelves',
      preheader: 'New brands and favorites you asked for.',
      blocks: [
        makeBlock('header'),
        makeBlock('hero', { eyebrow: 'New this week', headline: 'Fresh on our shelves', text: 'New products from your favorite brands — come try them first.', buttonText: 'See what’s new', buttonUrl: s.shopUrl }),
        makeBlock('products', { heading: 'Just arrived', columns: 2, items: [] }),
        makeBlock('button', { text: 'Visit us today', url: s.mapsUrl }),
      ],
    }),
  },
  {
    id: 'feedback', name: 'Feedback survey', emoji: '⭐',
    description: 'Ask customers to rate their visit with one tap (1–5 stars). Ratings and comments show in the report.',
    like: 'Walmart “Please provide feedback”',
    build: () => ({
      subject: 'How did we do? Tell us in one tap',
      preheader: 'Your answer helps us get better — it takes 5 seconds.',
      blocks: [
        makeBlock('header', { hideNav: true }),
        makeBlock('text', { align: 'center', heading: 'Thanks for shopping with us, {{first_name|friend}}!', body: 'We’d love to hear how your visit went. Tap a star below — you can add a comment after.' }),
        makeBlock('feedback', { heading: '', question: 'How likely are you to recommend {{store_name}} to a friend?', style: 'stars', lowLabel: 'Not likely', highLabel: 'Very likely', note: 'Tapping a star sends your rating right away.' }),
        makeBlock('fineprint', { text: 'Questions or a problem with an order? Call us at {{store_phone}}.' }),
      ],
    }),
  },
  {
    id: 'announcement', name: 'Store news', emoji: '📢',
    description: 'Holiday hours, a new service, an event or a tasting day. Mostly text, one button.',
    like: 'Store announcement',
    build: s => ({
      subject: 'Store news: holiday hours',
      preheader: 'Plan your visit — here are our hours this week.',
      blocks: [
        makeBlock('header'),
        makeBlock('hero', { headline: 'Holiday hours', text: 'We’re open for you all week. Here’s when to find us:', buttonText: '', buttonUrl: '' }),
        makeBlock('text', { body: '- **Monday–Friday:** 8 AM – 9 PM\n- **Saturday:** 8 AM – 10 PM\n- **Sunday:** 9 AM – 8 PM\n\nQuestions? Call {{store_phone}}.' }),
        makeBlock('button', { text: 'Get directions', url: s.mapsUrl }),
      ],
    }),
  },
  {
    id: 'letter', name: 'Plain letter', emoji: '✉️',
    description: 'A short personal note from the owner — little design, lands in the main inbox more often.',
    like: 'Personal note',
    build: () => ({
      subject: 'A quick thank-you from all of us',
      preheader: 'And something we’re excited to share with you.',
      blocks: [
        makeBlock('header', { hideNav: true }),
        makeBlock('text', { body: 'Hi {{first_name|there}},\n\nThank you for being part of our store family. Every week we work to bring you fresh food at fair prices, and your visits make it possible.\n\nThis week we have something new to share: …\n\nSee you soon,\nThe team at {{store_name}}' }),
      ],
    }),
  },
  {
    id: 'winback', name: 'We miss you', emoji: '💚', audience: { segment: 'lapsed', days: 60 },
    description: 'For customers who haven’t shopped in a while — a warm note and a reason to come back.',
    like: 'Win-back',
    build: s => ({
      subject: 'We miss you, {{first_name|friend}} — here’s $5 off',
      preheader: 'Come back this month and save on your next basket.',
      blocks: [
        makeBlock('header'),
        makeBlock('hero', { headline: 'We miss you, {{first_name|friend}}!', text: 'It’s been a while. A lot has changed — new products, new lower prices. Come see us.', buttonText: '', buttonUrl: '' }),
        makeBlock('coupon', { amount: '$5 OFF', headline: 'your next order of $30 or more', code: 'WELCOMEBACK', expires: inDays(30), buttonText: 'Plan your visit', buttonUrl: s.mapsUrl }),
        makeBlock('products', { heading: 'New since your last visit', columns: 3, items: [] }),
        makeBlock('fineprint', { text: 'One per customer. Not valid with other offers. Ends on the date shown.' }),
      ],
    }),
  },
  {
    id: 'birthday', name: 'Birthday month', emoji: '🎂', audience: { segment: 'birthday' },
    description: 'Goes to customers whose birthday (from Markt POS) is this month, with a small treat.',
    like: 'Birthday treat',
    build: () => ({
      subject: 'Happy birthday month, {{first_name|friend}}! 🎂',
      preheader: 'A little birthday treat from all of us — inside.',
      blocks: [
        makeBlock('header', { hideNav: true }),
        makeBlock('hero', { headline: 'Happy birthday, {{first_name|friend}}! 🎉', text: 'To celebrate, here’s a treat on us this month.', buttonText: '', buttonUrl: '', bg: '#fdf3e1' }),
        makeBlock('coupon', { amount: '10% OFF', headline: 'one order this month', instore: 'Show this email at the register.', expires: (() => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0)) })() }),
        makeBlock('fineprint', { text: 'One use. Not valid with other offers. Ends on the last day of this month.' }),
      ],
    }),
  },
  {
    id: 'custom', name: 'Start from scratch', emoji: '➕',
    description: 'Just a header and a text block — add any blocks you want.',
    like: '',
    build: () => ({ subject: '', preheader: '', blocks: [makeBlock('header'), makeBlock('text', { body: 'Hi {{first_name|there}},\n\n' })] }),
  },
]

export const FORMAT_NAMES = Object.fromEntries(FORMATS.map(f => [f.id, f.name]))

export const SEGMENTS = [
  { id: 'all', label: 'Everyone on the list', hint: 'All subscribed customers' },
  { id: 'recent', label: 'Shopped recently', hint: 'Bought something in the last N days', days: true },
  { id: 'lapsed', label: 'Haven’t shopped in a while', hint: 'POS customers with no purchase in the last N days', days: true },
  { id: 'top', label: 'Best customers', hint: 'Top % by money spent', percent: true },
  { id: 'points', label: 'Loyalty points', hint: 'Has at least N points', points: true },
  { id: 'birthday', label: 'Birthday month', hint: 'Birthday (from Markt POS) in the month', month: true },
  { id: 'engaged', label: 'Engaged readers', hint: 'Opened or clicked in the last 90 days' },
  { id: 'new', label: 'New on the list', hint: 'Added in the last N days', days: true },
  { id: 'signups', label: 'Website sign-ups', hint: 'Signed up on the form' },
  { id: 'pos', label: 'POS customers only', hint: 'Not website sign-ups' },
]
