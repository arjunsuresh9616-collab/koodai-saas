/* =====================================================================
   Koodai: shop business details & policy templates.
   Used by the shop app (index.html) and the online store (store.html).
   Each shop fills its details once; these templates turn them into
   readable policies. A shop can replace any template with its own text.
   ===================================================================== */
(function () {
  const e = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const REFUND_HOW = {
    choice: 'a replacement or a refund, as you prefer',
    replace: 'a replacement',
    refund: 'a refund to your original payment method',
    credit: 'store credit for your next order'
  };
  const CANCEL = {
    before_packed: 'You can cancel your order free of charge until the store starts packing it.',
    before_confirm: 'You can cancel your order free of charge until the store confirms it.',
    call: 'To cancel an order, please call the store as soon as possible. Orders that are already packed or out for delivery cannot be cancelled.'
  };

  // The policy pages shown on the online store, in order.
  const DOCS = [
    ['about', 'About & contact'],
    ['terms', 'Terms of use'],
    ['privacy', 'Privacy policy'],
    ['refund', 'Refund & cancellation'],
    ['delivery', 'Delivery policy']
  ];

  function facts(shop) {
    const i = (shop && shop.info) || {};
    const name = i.legal_name || (shop && shop.name) || 'the store';
    return {
      i, name,
      store: (shop && shop.name) || name,
      phone: i.phone2 || (shop && shop.phone) || '',
      email: i.email || '',
      addr: i.address || '',
      days: i.refund_days != null ? +i.refund_days : 1,
      how: REFUND_HOW[i.refund_how] || REFUND_HOW.choice,
      cancel: CANCEL[i.cancel_rule] || CANCEL.before_packed,
      area: i.delivery_area || 'the areas shown on our online store',
      time: i.delivery_time || 'the delivery slot or estimated time shown when you order'
    };
  }
  const contactLine = f => [f.phone && 'phone ' + f.phone, f.email && 'email ' + f.email].filter(Boolean).join(' or ') || 'the contact details on this page';

  // Plain-text templates. Blank lines separate paragraphs; lines starting with "- " are list items.
  function template(k, shop) {
    const f = facts(shop), i = f.i;
    if (k === 'about') return [
      `${f.store} is run by ${f.name}.`,
      f.addr ? `Address: ${f.addr}` : '',
      `Customer care: ${contactLine(f)}.`,
      i.fssai ? `FSSAI licence / registration number: ${i.fssai}` : '',
      i.gstin ? `GSTIN: ${i.gstin}` : '',
      i.go_name ? `Grievance officer\n- Name: ${i.go_name}${i.go_desig ? '\n- Designation: ' + i.go_desig : ''}${i.go_phone ? '\n- Phone: ' + i.go_phone : ''}${i.go_email ? '\n- Email: ' + i.go_email : ''}\n\nThe grievance officer will acknowledge a complaint within 48 hours and try to resolve it within one month.` : ''
    ].filter(Boolean).join('\n\n');
    if (k === 'terms') return [
      `These terms apply when you order from ${f.store} (run by ${f.name}) through this online store. By placing an order you agree to them.`,
      `Products and prices\n- Prices are shown per kg or per unit and include taxes where applicable.\n- Fresh produce is sold by weight. The store weighs your items when packing, so the final bill can be slightly more or less than the estimate.\n- Pictures are for reference; natural produce varies in size and colour.\n- An item can sell out after you order. If so, we will remove it from your bill or contact you.`,
      `Orders\n- An order is accepted when the store confirms it.\n- We may refuse or cancel an order, for example when an item is out of stock or the address is outside our delivery area. If you have already paid, you will get the money back.`,
      `Payment\n- You can pay by UPI or cash on delivery, where offered.\n- For UPI payments, the store confirms the order after it receives the money.`,
      `Delivery, refunds and cancellation are explained in our Delivery policy and Refund & cancellation policy.`,
      `Questions or complaints: ${contactLine(f)}.${i.go_name ? ' You can also contact our grievance officer, ' + i.go_name + ', shown on the About & contact page.' : ''}`,
      `These terms are governed by the laws of India.`
    ].join('\n\n');
    if (k === 'privacy') return [
      `${f.name} ("we") runs this online store for ${f.store}. This policy explains what we collect and why.`,
      `What we collect\n- Your name, mobile number and delivery address.\n- Your location, only if you allow it, to check that we deliver to you.\n- Your orders and payment details such as the UPI reference number. We never see or store your UPI PIN, card or bank login.`,
      `Why we use it\n- To take, pack, deliver and bill your order.\n- To contact you about your order, for example on phone or WhatsApp.\n- To keep records required by law, such as bills.`,
      `Sharing\n- We share your name, phone and address only with the person delivering your order.\n- We do not sell your data.\n- Our software provider, Koodai, stores the data securely for us.`,
      `Your choices\n- You can ask us to see, correct or delete your details by contacting us at ${contactLine(f)}.\n- We keep order and bill records for as long as the law requires.`
    ].join('\n\n');
    if (k === 'refund') return [
      `Cancellation\n- ${f.cancel}\n- If you paid by UPI for a cancelled order, the full amount is refunded.`,
      `Problems with your order\n- Please check your items when they arrive.\n- If something is missing, damaged or not fresh, tell us within ${f.days === 0 ? 'the same day' : f.days === 1 ? '24 hours' : f.days + ' days'} of delivery, with a photo if possible, at ${contactLine(f)}.\n- We will give you ${f.how}.`,
      `Weight difference\n- Fresh produce is billed by actual weight. If you paid more than the final bill, we refund the difference.`,
      `How refunds are paid\n- UPI payments are refunded to the same UPI account, usually within 5 to 7 working days.\n- Cash on delivery orders are refunded by UPI or as store credit, as you choose.`
    ].join('\n\n');
    if (k === 'delivery') return [
      `Where we deliver\n- We deliver to ${f.area}. Enter your location on the store to check.`,
      `When we deliver\n- We deliver within ${f.time}. Delays can happen because of weather, traffic or high demand; we will contact you if your order is late.`,
      `Charges\n- Any delivery charge and minimum order value are shown in your cart before you order.`,
      `At delivery\n- Please make sure someone is available to receive the order. If we cannot reach you, we will call you to arrange another time.`
    ].join('\n\n');
    return '';
  }

  // The text actually shown: the shop's own text if it wrote one, otherwise the template.
  function text(k, shop) {
    const i = (shop && shop.info) || {};
    return i['p_' + k] || template(k, shop);
  }

  // Turn plain text into safe HTML paragraphs and lists.
  function html(t) {
    return String(t || '').split(/\n{2,}/).map(block => {
      const lines = block.split('\n');
      const head = lines[0] && !lines[0].startsWith('- ') && lines.length > 1 && lines.slice(1).every(l => l.startsWith('- ')) ? lines.shift() : null;
      const items = lines.filter(l => l.startsWith('- '));
      if (items.length && items.length === lines.length) return (head ? `<h4>${e(head)}</h4>` : '') + '<ul>' + items.map(l => `<li>${e(l.slice(2))}</li>`).join('') + '</ul>';
      return `<p>${lines.map(e).join('<br>')}</p>`;
    }).join('');
  }

  // Which important details are still missing (for the shop app checklist).
  function missing(shop) {
    const i = (shop && shop.info) || {}, m = [];
    if (!i.legal_name) m.push('Legal business name');
    if (!i.address) m.push('Address');
    if (!(i.phone2 || (shop && shop.phone))) m.push('Customer care phone');
    if (!i.email) m.push('Customer care email');
    if (!i.go_name || !(i.go_phone || i.go_email)) m.push('Grievance officer');
    if (!i.fssai) m.push('FSSAI number');
    return m;
  }

  // Small header for printed bills and receipts.
  function billHead(shop) {
    const i = (shop && shop.info) || {};
    const parts = [i.legal_name && i.legal_name !== (shop && shop.name) ? e(i.legal_name) : '', i.address ? e(i.address) : '',
      i.gstin ? 'GSTIN: ' + e(i.gstin) : '', i.fssai ? 'FSSAI: ' + e(i.fssai) : ''].filter(Boolean);
    return parts.length ? `<div class="kd-bh" style="font-size:12.5px;line-height:1.45;color:inherit;opacity:.85;margin:4px 0 8px">${parts.join('<br>')}</div>` : '';
  }

  window.KDP = { DOCS, REFUND_HOW, CANCEL, template, text, html, missing, billHead };
})();
