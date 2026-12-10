import { sb, store } from './common.js';

// Shared app state for the staff app
export const S = {
  user: null,
  memberships: [],   // [{ member, shop }]
  shop: null,
  member: null,
  locations: [],     // branches this user can use
  loc: null,         // current branch
  products: [],
};

export const isAdmin = () => S.member?.role === 'admin';

export function onlineAllowed() {
  const s = S.shop;
  if (!s || !['online', 'full'].includes(s.plan)) return false;
  return s.status === 'active' || (s.status === 'trial' && new Date(s.trial_ends_at) > new Date());
}

export async function loadProducts() {
  const { data, error } = await sb.from('products').select('*').eq('shop_id', S.shop.id).order('category').order('name');
  if (error) throw error;
  S.products = data;
  return data;
}

export async function loadLocations() {
  const { data: locs, error } = await sb.from('locations').select('*').eq('shop_id', S.shop.id).eq('active', true).order('created_at');
  if (error) throw error;
  if (isAdmin()) S.locations = locs;
  else {
    const { data: ml } = await sb.from('member_locations').select('location_id').eq('member_id', S.member.id);
    const ids = new Set((ml || []).map(r => r.location_id));
    S.locations = locs.filter(l => ids.has(l.id));
  }
  const saved = store('koodai_loc_' + S.shop.id);
  S.loc = S.locations.find(l => l.id === saved) || S.locations[0] || null;
}

export function setLoc(id) {
  S.loc = S.locations.find(l => l.id === id) || S.loc;
  store('koodai_loc_' + S.shop.id, S.loc?.id);
}
