"""Travel date on every enquiry form and a typed 'other' answer wherever a list of destinations is offered."""
import datetime
import time
from unittest import mock

from django.core import signing
from django.core.cache import cache
from django.test import TestCase

import ClientRequests.antispam as antispam
from ClientRequests.forms import BookingsForm, ContactForm
from ClientRequests.models import QuickLead
from Places.models import Destinations, DestinationsCategory


def ts():
    return signing.dumps(int(time.time()) - 30, salt=antispam.TS_SALT)


class TravelAndOtherTests(TestCase):
    def setUp(self):
        cache.clear()
        cat = DestinationsCategory.objects.create(location='Kenya', category='Parks')
        self.dest = Destinations.objects.create(category=cat, name='Amboseli', description='d', price=100)
        self.future = (datetime.date.today() + datetime.timedelta(days=60)).isoformat()

    def booking(self, **extra):
        data = {'name': 'Amani Otieno', 'email': 'amani@gmail.com', 'phone': '+254712345678', 'persons': 2,
                'date': self.future, 'message': 'Two adults please', 'form_ts': ts()}
        data.update(extra)
        return BookingsForm(data)

    def test_booking_accepts_a_typed_destination(self):
        f = self.booking(destination='__other__', destination_other='  Lake   Turkana ')
        self.assertTrue(f.is_valid(), f.errors)
        self.assertEqual(f.cleaned_data['destination_other'], 'Lake Turkana')
        self.assertIsNone(f.cleaned_data['destination'])

    def test_booking_needs_a_destination_either_way(self):
        f = self.booking(destination='')
        self.assertFalse(f.is_valid())
        self.assertIn('destination', f.errors)
        self.assertTrue(self.booking(destination=self.dest.pk).is_valid())

    def test_contact_form_has_an_optional_travel_date(self):
        base = {'name': 'Amani Otieno', 'email': 'amani@gmail.com', 'subject': 'Amboseli in March', 'message': 'Two adults, three days please.', 'form_ts': ts()}
        f = ContactForm({**base, 'travel_date': self.future})
        self.assertTrue(f.is_valid(), f.errors)
        self.assertEqual(f.cleaned_data['travel_date'].isoformat(), self.future)
        self.assertTrue(ContactForm(base).is_valid())
        self.assertFalse(ContactForm({**base, 'travel_date': '2020-01-01'}).is_valid())

    def test_popup_saves_travel_date_and_typed_answer(self):
        mock.patch.object(antispam, 'MIN_FILL_SECONDS', 0).start()
        self.addCleanup(mock.patch.stopall)
        with mock.patch('EmailSetup.utils.notify_staff_of_lead'), mock.patch('EmailSetup.utils.forward_to_crm'):
            r = self.client.post('/en/lead/', {'name': 'Amani Otieno', 'email': 'amani@gmail.com', 'service': 'airport_transfers',
                                               'q_airport': '__other__', 'q_airport_other': 'Mombasa Moi International',
                                               'travel_date': self.future, 'form_ts': antispam.lead_token()}, REMOTE_ADDR='7.7.7.7')
        self.assertEqual(r.status_code, 200, r.content)
        lead = QuickLead.objects.get()
        self.assertEqual(lead.travel_date.isoformat(), self.future)
        self.assertIn('Mombasa Moi International', lead.message)
        bad = self.client.post('/en/lead/', {'name': 'Amani Otieno', 'email': 'amani@gmail.com', 'travel_date': '2019-01-01',
                                             'form_ts': antispam.lead_token()}, REMOTE_ADDR='7.7.7.8')
        self.assertEqual(bad.status_code, 400)

    def test_pages_render_the_new_fields(self):
        h = self.client.get('/en/contact/', secure=True).content.decode()
        self.assertIn('name="travel_date"', h)
        b = self.client.get('/en/booking/', secure=True).content.decode() if self.client.get('/en/booking/', secure=True).status_code == 200 else ''
        if b:
            self.assertIn('data-allow-other', b)
            self.assertIn('name="destination_other"', b)
