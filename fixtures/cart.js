// fixtures/cart.js — 被建模对象（plant）。故意留下两个真实缺陷，用来验证模型能否发现它们。
// 状态: { items: Line[], totalCents: number }
// 转移: add / remove / setQty

export function createCart() {
  return { items: [], totalCents: 0 };
}

export function add(cart, item) {
  const line = { sku: item.sku, priceCents: item.priceCents, qty: item.qty };
  cart.items.push(line);
  cart.totalCents += line.priceCents * line.qty;
  return cart;
}

export function remove(cart, sku) {
  const i = cart.items.findIndex((l) => l.sku === sku);
  if (i >= 0) cart.items.splice(i, 1);
  // 缺陷 1: totalCents 未随移除而更新 → 破坏 INV-CART-TOTAL
  return cart;
}

export function setQty(cart, sku, qty) {
  const line = cart.items.find((l) => l.sku === sku);
  if (!line) return cart;
  line.qty = qty;
  // 缺陷 2: 未拒绝 qty <= 0，且 totalCents 未重算 → 破坏 INV-CART-QTY-POS
  return cart;
}

export function total(cart) {
  return cart.totalCents;
}
