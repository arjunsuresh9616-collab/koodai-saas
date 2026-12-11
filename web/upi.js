/* Fresh Basket UPI helper. Builds standard UPI payment links. No payment gateway, no server callback:
   a UPI link only opens the customer's UPI app. It can NOT tell the website that the money arrived,
   so an order is marked Paid only after the store verifies the payment. */
window.UPI = {
  isAndroid: function () { return /Android/i.test(navigator.userAgent || ''); },
  isIOS: function () { return /iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (/Macintosh/i.test(navigator.userAgent || '') && (navigator.maxTouchPoints || 0) > 1); },
  /* a phone or tablet: also catches "desktop site" mode and in-app browsers that hide the word Android/iPhone */
  isMobile: function () {
    var ua = navigator.userAgent || '';
    if (this.isAndroid() || this.isIOS() || /Mobile|Silk|Opera Mini/i.test(ua)) return true;
    if (navigator.userAgentData && navigator.userAgentData.mobile) return true;
    return (navigator.maxTouchPoints || 0) > 1 && Math.min(screen.width, screen.height) <= 900;
  },
  /* c = { pa: merchant UPI ID, pn: shop name, am: amount, tn: order note, tr: unique order reference } */
  params: function (c) {
    var e = encodeURIComponent;
    return ['pa=' + e(c.pa).replace(/%40/g, '@'), 'pn=' + e(c.pn), 'am=' + Number(c.am).toFixed(2), 'cu=INR',
            'tn=' + e(String(c.tn).slice(0, 60)), 'tr=' + e(String(c.tr).slice(0, 35))].join('&');
  },
  link: function (c) { return 'upi://pay?' + this.params(c); },
  /* app: 'gpay' | 'phonepe' | 'paytm' | 'upi' (any UPI app: the phone shows its app chooser) */
  appLink: function (app, c) {
    var p = this.params(c);
    if (this.isAndroid()) {
      var pk = { gpay: 'com.google.android.apps.nbu.paisa.user', phonepe: 'com.phonepe.app', paytm: 'net.one97.paytm' }[app];
      return pk ? 'intent://pay?' + p + '#Intent;scheme=upi;package=' + pk + ';end' : 'upi://pay?' + p;
    }
    if (this.isIOS()) {
      var sc = { gpay: 'gpay://upi/pay?', phonepe: 'phonepe://pay?', paytm: 'paytmmp://pay?' }[app];
      return (sc || 'upi://pay?') + p;
    }
    return 'upi://pay?' + p;
  },
  open: function (app, c) { window.location.href = this.appLink(app, c); },
  /* desktop: draw a QR code of the UPI link so the customer can scan it with a UPI app on a phone */
  qr: function (el, c) {
    var link = this.link(c);
    var draw = function () { el.innerHTML = ''; new QRCode(el, { text: link, width: 200, height: 200, correctLevel: QRCode.CorrectLevel.M }); };
    if (window.QRCode) return draw();
    var s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
    s.onload = draw;
    s.onerror = function () { el.textContent = 'The QR code could not be loaded. Open this page on your phone, or copy the payment link.'; };
    document.head.appendChild(s);
  },
  copy: function (c, done) {
    var l = this.link(c);
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(l).then(function () { done(true); }, function () { done(false); });
    else done(false);
  }
};
