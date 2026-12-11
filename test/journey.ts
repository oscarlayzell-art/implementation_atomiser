// A test journey through a shop, one page load at a time: each load sets its context before DY's
// scripts, DY's script sends a uia page view carrying it, the site's server sets _dyid_server, and
// dpx events go out at ms from the load's start.

import type { LogEntry } from '../src/shared/log.ts';
import { cookie, DYID, dpx, load, serverSets, SITE, snapshot, T0, uia, type LoadOptions } from './fixtures.ts';

export type Events = Array<[number, string, Record<string, unknown>]>;

export const MINUTE = 60_000;

export function shopLoad(at: number, path: string, ctx: unknown, events: Events = [], o: LoadOptions = {}): LogEntry[] {
  const t0 = T0 + at;
  const url = `${SITE}${path}`;
  return load({ t0, url, contextValue: ctx, sent: at ? ['_dyid', '_dyid_server'] : [], ...o })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat(uia(t0 + 200, ctx, url))
    .concat(serverSets(t0 + 1, DYID, undefined, url))
    .concat(snapshot(t0 + 600, [cookie('_dyid', DYID), cookie('_dyid_server', DYID)]))
    .concat(events.map(([ms, name, props]) => dpx(t0 + ms, name, props, url)));
}

export const LINE = (productId: string, quantity = 1, itemPrice = 25) => ({ productId, quantity, itemPrice });

export const ADD = (productId: string, cart: unknown[]) => ({ dyType: 'add-to-cart-v1', value: 25, currency: 'GBP', productId, quantity: 1, cart });

export const SYNC = (cart: Array<{ quantity: number; itemPrice: number }>): [number, string, Record<string, unknown>] =>
  [400, 'Sync Cart', { dyType: 'sync-cart-v1', value: cart.reduce((n, x) => n + x.quantity * x.itemPrice, 0), currency: 'GBP', cart }];

/** Home, a category, a product added to the cart, the cart, the order, then a login. Sync Cart on every load. */
export function journey(): LogEntry[] {
  const cart = [LINE('SKU-1')];
  return [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])]),
    ...shopLoad(1 * MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women', 'Dresses'] }, [SYNC([])]),
    ...shopLoad(2 * MINUTE, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([]), [1500, 'Add to Cart', ADD('SKU-1', cart)]]),
    ...shopLoad(3 * MINUTE, '/basket', { type: 'CART', data: ['SKU-1'] }, [SYNC(cart)]),
    ...shopLoad(4 * MINUTE, '/order/thanks', { type: 'OTHER', data: ['Order confirmation'] }, [
      [300, 'Purchase', { dyType: 'purchase-v1', value: 25, currency: 'GBP', uniqueTransactionId: 'ORDER-1001', cart }],
      SYNC([]),
    ]),
    ...shopLoad(5 * MINUTE, '/account', { type: 'OTHER', data: ['Account'] }, [SYNC([]), [900, 'Login', { dyType: 'login-v1', cuid: 'c0ffee-4711', cuidType: 'id' }]]),
  ];
}
