// Discounts never add up. The biggest one wins.
export function discountFor(user, plan, salesmanLevels) {
  const salesman = plan.salesman_discount && user.salesman_level ? salesmanLevels[user.salesman_level - 1].discount : 0;
  return Math.max(salesman, user.personal_discount);
}
