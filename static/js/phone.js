/* Country-code picker for phone / WhatsApp fields. No library and no IP lookup: the country is guessed from the
   device's time zone or language, the visitor can change it with the phone's own picker, and the full international
   number (+254712345678) is written into the field just before the form is sent. */
(function () {
  'use strict';
  var DIAL = 'AF93,AL355,DZ213,AS1,AD376,AO244,AI1,AG1,AR54,AM374,AW297,AU61,AT43,AZ994,BS1,BH973,BD880,BB1,BY375,BE32,BZ501,BJ229,BM1,BT975,BO591,BA387,BW267,BR55,VG1,BN673,BG359,BF226,BI257,KH855,CM237,CA1,CV238,KY1,CF236,TD235,CL56,CN86,CO57,KM269,CG242,CD243,CK682,CR506,CI225,HR385,CU53,CW599,CY357,CZ420,DK45,DJ253,DM1,DO1,EC593,EG20,SV503,GQ240,ER291,EE372,SZ268,ET251,FK500,FO298,FJ679,FI358,FR33,GF594,PF689,GA241,GM220,GE995,DE49,GH233,GI350,GR30,GL299,GD1,GP590,GU1,GT502,GG44,GN224,GW245,GY592,HT509,HN504,HK852,HU36,IS354,IN91,ID62,IR98,IQ964,IE353,IM44,IL972,IT39,JM1,JP81,JE44,JO962,KZ7,KE254,KI686,KW965,KG996,LA856,LV371,LB961,LS266,LR231,LY218,LI423,LT370,LU352,MO853,MG261,MW265,MY60,MV960,ML223,MT356,MH692,MQ596,MR222,MU230,YT262,MX52,FM691,MD373,MC377,MN976,ME382,MS1,MA212,MZ258,MM95,NA264,NR674,NP977,NL31,NC687,NZ64,NI505,NE227,NG234,NU683,NF672,KP850,MK389,MP1,NO47,OM968,PK92,PW680,PS970,PA507,PG675,PY595,PE51,PH63,PL48,PT351,PR1,QA974,RE262,RO40,RU7,RW250,KN1,LC1,VC1,WS685,SM378,ST239,SA966,SN221,RS381,SC248,SL232,SG65,SX1,SK421,SI386,SB677,SO252,ZA27,KR82,SS211,ES34,LK94,SD249,SR597,SE46,CH41,SY963,TW886,TJ992,TZ255,TH66,TL670,TG228,TO676,TT1,TN216,TR90,TM993,TC1,TV688,UG256,UA380,AE971,GB44,US1,VI1,UY598,UZ998,VU678,VE58,VN84,YE967,ZM260,ZW263';
  var TOP = ['KE', 'UG', 'TZ', 'RW', 'US', 'GB', 'DE', 'FR', 'IT', 'ES', 'NL', 'AE', 'IN', 'CN', 'ZA', 'NG', 'ET', 'CA', 'AU'];
  var ZONES = { 'Africa/Nairobi': 'KE', 'Africa/Kampala': 'UG', 'Africa/Dar_es_Salaam': 'TZ', 'Africa/Kigali': 'RW', 'Africa/Bujumbura': 'BI', 'Africa/Addis_Ababa': 'ET', 'Africa/Mogadishu': 'SO', 'Africa/Juba': 'SS', 'Africa/Khartoum': 'SD', 'Africa/Cairo': 'EG', 'Africa/Lagos': 'NG', 'Africa/Accra': 'GH', 'Africa/Johannesburg': 'ZA', 'Africa/Lusaka': 'ZM', 'Africa/Harare': 'ZW', 'Africa/Blantyre': 'MW', 'Africa/Maputo': 'MZ', 'Africa/Kinshasa': 'CD', 'Africa/Casablanca': 'MA', 'Europe/London': 'GB', 'Europe/Dublin': 'IE', 'Europe/Paris': 'FR', 'Europe/Berlin': 'DE', 'Europe/Rome': 'IT', 'Europe/Madrid': 'ES', 'Europe/Lisbon': 'PT', 'Europe/Amsterdam': 'NL', 'Europe/Brussels': 'BE', 'Europe/Zurich': 'CH', 'Europe/Vienna': 'AT', 'Europe/Stockholm': 'SE', 'Europe/Oslo': 'NO', 'Europe/Copenhagen': 'DK', 'Europe/Helsinki': 'FI', 'Europe/Warsaw': 'PL', 'Europe/Prague': 'CZ', 'Europe/Athens': 'GR', 'Europe/Moscow': 'RU', 'Europe/Istanbul': 'TR', 'Asia/Dubai': 'AE', 'Asia/Qatar': 'QA', 'Asia/Riyadh': 'SA', 'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Asia/Karachi': 'PK', 'Asia/Shanghai': 'CN', 'Asia/Hong_Kong': 'HK', 'Asia/Singapore': 'SG', 'Asia/Tokyo': 'JP', 'Asia/Seoul': 'KR', 'Asia/Bangkok': 'TH', 'Asia/Jakarta': 'ID', 'Asia/Kuala_Lumpur': 'MY', 'Australia/Sydney': 'AU', 'Australia/Melbourne': 'AU', 'Pacific/Auckland': 'NZ', 'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US', 'America/Los_Angeles': 'US', 'America/Toronto': 'CA', 'America/Vancouver': 'CA', 'America/Mexico_City': 'MX', 'America/Sao_Paulo': 'BR', 'America/Argentina/Buenos_Aires': 'AR' };

  var inputs = document.querySelectorAll('input[type="tel"], form input[name="phone"]');
  if (!inputs.length) return;
  var codes = {};
  DIAL.split(',').forEach(function (p) { codes[p.slice(0, 2)] = p.slice(2); });
  var names;
  try { names = new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'region' }); } catch (e) {}
  var nameOf = function (cc) { try { return (names && names.of(cc)) || cc; } catch (e) { return cc; } };
  var flag = function (cc) { return String.fromCodePoint(127397 + cc.charCodeAt(0), 127397 + cc.charCodeAt(1)); };
  var guess = function () {
    try { var z = ZONES[Intl.DateTimeFormat().resolvedOptions().timeZone]; if (z) return z; } catch (e) {}
    var m = /-([A-Z]{2})\b/.exec(navigator.language || '');
    return m && codes[m[1]] ? m[1] : 'KE';
  };
  var all = Object.keys(codes).sort(function (a, b) { return nameOf(a).localeCompare(nameOf(b)); });
  var option = function (cc) { var o = document.createElement('option'); o.value = cc; o.textContent = flag(cc) + ' ' + nameOf(cc) + ' +' + codes[cc]; return o; };

  var international = function (value, cc) {
    var v = value.trim(), d = v.replace(/\D/g, ''), dial = codes[cc];
    if (!d || /[^0-9+ ()\-.]/.test(v)) return value;                      // leave junk for the form's own validation
    if (v.charAt(0) === '+') return '+' + d;
    if (d.slice(0, 2) === '00') return '+' + d.slice(2);
    if (d.indexOf(dial) === 0 && d.length > 10) return '+' + d;           // code typed without the +
    if (cc !== 'IT') d = d.replace(/^0+/, '');                           // 0712... -> 712...
    return d.length < 6 ? value : '+' + dial + d;
  };

  var fields = [];
  Array.prototype.forEach.call(inputs, function (input, i) {
    var cc = guess();
    var box = document.createElement('span'); box.className = 'phone-cc';
    var pick = document.createElement('span'); pick.className = 'phone-cc-pick';
    var shown = document.createElement('span'); shown.setAttribute('aria-hidden', 'true');
    var select = document.createElement('select'); select.setAttribute('aria-label', 'Country code'); select.autocomplete = 'off';
    TOP.forEach(function (c) { select.appendChild(option(c)); });
    var line = document.createElement('option'); line.disabled = true; line.textContent = '──────────'; select.appendChild(line);
    all.forEach(function (c) { if (TOP.indexOf(c) < 0) select.appendChild(option(c)); });
    var show = function () { shown.textContent = flag(select.value) + ' +' + codes[select.value]; };
    select.value = cc; show();
    select.addEventListener('change', function () { show(); input.focus(); });

    var label = input.closest('label');                                   // keep "tap the label" focusing the number
    if (!input.id) input.id = 'phone-field-' + i;
    if (label) {
      label.htmlFor = input.id;
      if (label.parentNode.classList.contains('form-grid')) {             // full width: a half column is too narrow on phones
        label.classList.add('span-2');
        var prev = label.previousElementSibling;
        if (prev && prev.querySelector('input[type="email"]')) prev.classList.add('span-2');
      }
    }
    input.parentNode.insertBefore(box, input);
    pick.appendChild(shown); pick.appendChild(select); box.appendChild(pick); box.appendChild(input);
    input.type = 'tel'; input.setAttribute('inputmode', 'tel'); input.setAttribute('autocomplete', 'tel-national');
    input.placeholder = '712 345 678';
    input.addEventListener('input', function () {                         // typed or autofilled "+234..." moves the picker
      var v = input.value.replace(/[^\d+]/g, '');
      if (v.charAt(0) !== '+') return;
      for (var n = 4; n > 0; n--) {
        var d = v.slice(1, 1 + n);
        if (codes[select.value] === d) return show();
        var hit = TOP.concat(all).filter(function (c) { return codes[c] === d; })[0];
        if (hit) { select.value = hit; return show(); }
      }
    });
    fields.push({ input: input, select: select });
  });

  // capture phase: runs before each form's own validation and sending
  document.addEventListener('submit', function (e) {
    fields.forEach(function (f) { if (f.input.form === e.target && f.input.value) f.input.value = international(f.input.value, f.select.value); });
  }, true);
})();
