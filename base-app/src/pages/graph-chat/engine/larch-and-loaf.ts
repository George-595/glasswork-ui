import type { GraphEdge, GraphNode } from './types';

/* Larch & Loaf: a made-up bakery-café in a made-up town, used only to show the idea.
   A real client's graph is loaded from their own menu, booking system and FAQ sheet. */

const n = (
  id: string,
  type: GraphNode['type'],
  label: string,
  props: GraphNode['props'] = {},
): GraphNode => ({ id, type, label, props });

const items: GraphNode[] = [
  n('flat-white', 'item', 'Flat white', {
    price: 3.4,
    blurb: 'Double ristretto, 6 oz, silky milk',
    size: '6 oz',
    strength: 'Strong',
    caffeine: 'High',
  }),
  n('oat-latte', 'item', 'Oat latte', {
    price: 3.8,
    blurb: 'Single shot, 10 oz, barista oat milk',
    size: '10 oz',
    strength: 'Mellow',
    caffeine: 'Medium',
  }),
  n('chai', 'item', 'Spiced chai', {
    price: 3.6,
    blurb: 'House chai syrup, steamed milk',
    size: '10 oz',
    strength: 'Sweet, warming',
    caffeine: 'Low',
  }),
  n('cinnamon-bun', 'item', 'Cinnamon bun', { price: 3.2, blurb: 'Cardamom dough, baked at 7am' }),
  n('banana-bread', 'item', 'Vegan banana bread', { price: 3.0, blurb: 'Toasted, with walnuts' }),
  n('polenta-cake', 'item', 'Orange & polenta cake', { price: 3.5, blurb: 'Almond, orange syrup' }),
  n('coconut-flapjack', 'item', 'Coconut flapjack', {
    price: 2.8,
    blurb: 'Golden syrup, toasted coconut',
  }),
  n('avo-sourdough', 'item', 'Avocado sourdough', {
    price: 8.5,
    blurb: 'Chilli, lime, sesame seeds',
  }),
  n('shakshuka', 'item', 'Shakshuka', { price: 9.5, blurb: 'Two eggs, peppers, cumin' }),
  n('toastie', 'item', 'Ham & cheese toastie', {
    price: 7.0,
    blurb: 'Mature cheddar, grain mustard',
  }),
  n('squash-soup', 'item', 'Roast squash soup', {
    price: 6.5,
    blurb: 'With seeds; bread on the side',
  }),
];

const categories = [
  n('coffee', 'category', 'Coffee & tea'),
  n('bakes', 'category', 'Bakes'),
  n('brunch', 'category', 'Brunch & lunch'),
];

const allergens = ['milk', 'egg', 'gluten', 'nuts', 'sesame', 'mustard', 'celery'].map((a) =>
  n(a, 'allergen', a.charAt(0).toUpperCase() + a.slice(1)),
);

const diets = [
  n('vegan', 'diet', 'Vegan'),
  n('vegetarian', 'diet', 'Vegetarian'),
  n('gluten-free', 'diet', 'Gluten-free'),
  n('dairy-free', 'diet', 'Dairy-free'),
];

const days: GraphNode[] = [
  n('mon', 'day', 'Monday', { open: false }),
  n('tue', 'day', 'Tuesday', { open: true, from: '08:00', to: '16:00' }),
  n('wed', 'day', 'Wednesday', { open: true, from: '08:00', to: '16:00' }),
  n('thu', 'day', 'Thursday', { open: true, from: '08:00', to: '16:00' }),
  n('fri', 'day', 'Friday', { open: true, from: '08:00', to: '17:00' }),
  n('sat', 'day', 'Saturday', { open: true, from: '09:00', to: '17:00' }),
  n('sun', 'day', 'Sunday', { open: true, from: '09:00', to: '15:00' }),
];

/* Table times that take bookings, with the largest party each can still seat. */
const slotSeats: Record<string, Record<string, number>> = {
  fri: { '09:00': 6, '10:30': 4, '12:00': 2, '13:30': 6 },
  sat: { '09:00': 2, '10:30': 6, '12:00': 0, '13:30': 4, '15:00': 6 },
  sun: { '09:00': 4, '10:30': 0, '12:00': 6, '13:30': 2 },
};
const slots: GraphNode[] = [];
const slotEdges: GraphEdge[] = [];
for (const [day, times] of Object.entries(slotSeats)) {
  for (const [time, seats] of Object.entries(times)) {
    const id = `${day}-${time.replace(':', '')}`;
    slots.push(n(id, 'slot', time, { time, seats }));
    slotEdges.push({ from: day, to: id, type: 'HAS_SLOT' });
  }
}

/* Map positions are on a 0-100 grid for the drawn map; a real build uses the client's address. */
const places = [
  n('cafe', 'place', 'The café', { address: '12 Mill Lane, Millbrook', x: 52, y: 46 }),
  n('car-park', 'place', 'Mill Lane car park', {
    note: 'Pay and display, free after 6pm',
    x: 26,
    y: 30,
    walk: 2,
  }),
  n('station', 'place', 'Millbrook station', {
    note: 'Trains to the city every 30 min',
    x: 84,
    y: 76,
    walk: 6,
  }),
  n('bus-stop', 'place', 'Mill Lane bus stop', { note: 'Routes 7 and 12', x: 60, y: 22, walk: 1 }),
];

const faqs = [
  n('faq-dogs', 'faq', 'Dogs', {
    answer: 'Dogs are welcome downstairs. There is a water bowl by the door.',
    keywords: 'dog dogs pet pets puppy',
  }),
  n('faq-wifi', 'faq', 'Wi-Fi', {
    answer: 'Free Wi-Fi. The password is on your receipt.',
    keywords: 'wifi wi-fi internet password',
  }),
  n('faq-laptops', 'faq', 'Laptops', {
    answer: 'Laptops are welcome, except 11am to 2pm at weekends when it is busy.',
    keywords: 'laptop laptops work working remote',
  }),
  n('faq-access', 'faq', 'Access', {
    answer: 'Step-free entrance from Mill Lane and an accessible toilet on the ground floor.',
    keywords: 'wheelchair accessible access step steps pram buggy toilet',
  }),
  n('faq-orders', 'faq', 'Celebration cakes', {
    answer:
      'Celebration cakes and catering are ordered in person or by phone, at least 5 days ahead.',
    keywords: 'wedding weddings birthday celebration catering cater party',
  }),
  n('faq-kids', 'faq', 'Children', {
    answer: 'Two high chairs and a baby-change table. Kids eat half price on Sundays.',
    keywords: 'kids children child baby high chair highchair',
  }),
];

const business = n('larch', 'business', 'Larch & Loaf', {
  phone: '01234 000000',
  email: 'hello@example.com',
});

export const nodes: GraphNode[] = [
  business,
  ...items,
  ...categories,
  ...allergens,
  ...diets,
  ...days,
  ...slots,
  ...places,
  ...faqs,
];

const rel = (type: GraphEdge['type'], from: string, ...to: string[]): GraphEdge[] =>
  to.map((t) => ({ from, to: t, type }));

export const edges: GraphEdge[] = [
  ...rel('IN_CATEGORY', 'flat-white', 'coffee'),
  ...rel('IN_CATEGORY', 'oat-latte', 'coffee'),
  ...rel('IN_CATEGORY', 'chai', 'coffee'),
  ...['cinnamon-bun', 'banana-bread', 'polenta-cake', 'coconut-flapjack'].flatMap((i) =>
    rel('IN_CATEGORY', i, 'bakes'),
  ),
  ...['avo-sourdough', 'shakshuka', 'toastie', 'squash-soup'].flatMap((i) =>
    rel('IN_CATEGORY', i, 'brunch'),
  ),

  ...rel('CONTAINS', 'flat-white', 'milk'),
  ...rel('CONTAINS', 'chai', 'milk'),
  ...rel('CONTAINS', 'oat-latte', 'gluten'),
  ...rel('CONTAINS', 'cinnamon-bun', 'gluten', 'milk', 'egg'),
  ...rel('CONTAINS', 'banana-bread', 'gluten', 'nuts'),
  ...rel('CONTAINS', 'polenta-cake', 'egg', 'nuts'),
  ...rel('CONTAINS', 'coconut-flapjack', 'gluten'),
  ...rel('CONTAINS', 'avo-sourdough', 'gluten', 'sesame'),
  ...rel('CONTAINS', 'shakshuka', 'egg'),
  ...rel('CONTAINS', 'toastie', 'gluten', 'milk', 'mustard'),
  ...rel('CONTAINS', 'squash-soup', 'celery'),

  ...rel('SUITS', 'flat-white', 'vegetarian', 'gluten-free'),
  ...rel('SUITS', 'oat-latte', 'vegan', 'vegetarian', 'dairy-free'),
  ...rel('SUITS', 'chai', 'vegetarian', 'gluten-free'),
  ...rel('SUITS', 'cinnamon-bun', 'vegetarian'),
  ...rel('SUITS', 'banana-bread', 'vegan', 'vegetarian', 'dairy-free'),
  ...rel('SUITS', 'polenta-cake', 'vegetarian', 'gluten-free', 'dairy-free'),
  ...rel('SUITS', 'coconut-flapjack', 'vegan', 'vegetarian', 'dairy-free'),
  ...rel('SUITS', 'avo-sourdough', 'vegan', 'vegetarian', 'dairy-free'),
  ...rel('SUITS', 'shakshuka', 'vegetarian', 'gluten-free', 'dairy-free'),
  ...rel('SUITS', 'squash-soup', 'vegan', 'vegetarian', 'gluten-free', 'dairy-free'),

  ...rel('PAIRS_WITH', 'cinnamon-bun', 'flat-white', 'chai'),
  ...rel('PAIRS_WITH', 'banana-bread', 'oat-latte'),
  ...rel('PAIRS_WITH', 'polenta-cake', 'chai'),
  ...rel('PAIRS_WITH', 'shakshuka', 'flat-white'),
  ...rel('PAIRS_WITH', 'coconut-flapjack', 'oat-latte'),

  ...days.map((d) => ({ from: 'larch', to: d.id, type: 'OPEN_ON' as const })),
  ...slotEdges,
  ...rel('LOCATED_AT', 'larch', 'cafe'),
  ...rel('NEAR', 'cafe', 'car-park', 'station', 'bus-stop'),
  ...faqs.map((f) => ({ from: f.id, to: 'larch', type: 'ANSWERS' as const })),
];
