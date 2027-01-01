// Discounts never add up. The biggest one wins. Returns { percent, source } for the order.
export function discountFor(user, plan, salesmanLevels, offer) {
  const discounts = [{ percent: 0, source: null }];
  if (user.personal_discount) discounts.push({ percent: user.personal_discount, source: 'personal' });
  if (plan.salesman_discount && user.salesman_level) {
    discounts.push({ percent: salesmanLevels[user.salesman_level - 1].discount, source: 'salesman' });
  }
  if (offer && (offer.all_plans || offer.planIds.includes(plan.id))) {
    discounts.push({ percent: offer.percent, source: `offer:${offer.id}` });
  }
  return discounts.reduce((best, item) => (item.percent > best.percent ? item : best));
}
