from django import forms
from django.utils.translation import gettext_lazy as _
from django.core.exceptions import ValidationError
from .models import Bookings, Contact
from Places.models import Destinations
from datetime import date, datetime, timedelta
from .antispam import AntiSpamFormMixin

# bookings
class BookingsForm(AntiSpamFormMixin, forms.ModelForm):
    class Meta:
        model = Bookings
        fields = ['name', 'email', 'phone', 'destination', 'destination_other', 'persons', 'date', 'message']
        widgets = {
            'name': forms.TextInput(attrs={
                'class': 'form-control bg-white border-0',
                'placeholder': _('Your Name'),
                'required': 'required'
            }),
            'email': forms.EmailInput(attrs={
                'class': 'form-control bg-white border-0',
                'placeholder': _('Your Email'),
                'required': 'required'
            }),
            'phone': forms.TextInput(attrs={
                'class': 'form-control bg-white border-0',
                'placeholder': _('Phone Number'),
                'required': 'required'
            }),
            'destination': forms.Select(attrs={
                'class': 'form-select bg-white border-0',
                'data-allow-other': '1',
            }),
            'destination_other': forms.TextInput(attrs={
                'class': 'form-control bg-white border-0', 'maxlength': '100',
                'placeholder': _('Type where you would like to go'), 'data-other-for': 'destination',
            }),
            'persons': forms.Select(attrs={
                'class': 'form-select bg-white border-0',
                'required': 'required'
            }, choices=[(1, _('1 Person')), (2, _('2 Persons')), (3, _('3 Persons')), (4, _('4 Persons')), (5, _('5 Persons')), (6, _('6+ Persons'))]),
            'date': forms.DateInput(attrs={
                'class': 'form-control bg-white border-0',
                'type': 'date',
                'required': 'required',
                'min': date.today().isoformat(),
                'placeholder': _('Select Date')
            }),
            'message': forms.Textarea(attrs={
                'class': 'form-control bg-white border-0',
                'placeholder': _('Special Requests (Dietary, Accessibility, etc.)'),
                'rows': 3,
                'style': 'height: 100px'
            }),
        }
    
    def __init__(self, data=None, *args, **kwargs):
        if data is not None and data.get('destination') == '__other__':     # visitor typed their own destination
            data = data.copy()
            data['destination'] = ''
        super().__init__(data, *args, **kwargs)
        self.fields['destination'].required = False
        self.fields['destination_other'].required = False
        self.fields['destination_other'].label = False
        # Set up destination choices
        self.fields['destination'].queryset = Destinations.objects.all().order_by('name')
        self.fields['destination'].empty_label = _("Select Destination")
        
        # Set min date for date picker (today's date)
        self.fields['date'].widget.attrs['min'] = date.today().isoformat()
        
        # Customize labels (set to False for floating labels)
        self.fields['name'].label = False
        self.fields['email'].label = False
        self.fields['phone'].label = False
        self.fields['destination'].label = False
        self.fields['persons'].label = False
        self.fields['date'].label = _('Travel date')
        self.fields['message'].label = False
    
    def clean(self):
        cleaned = super().clean()
        if not self.errors and not cleaned.get('destination') and not (cleaned.get('destination_other') or '').strip():
            self.add_error('destination', _('Please choose a destination or type where you would like to go.'))
        return cleaned

    def clean_destination_other(self):
        return ' '.join((self.cleaned_data.get('destination_other') or '').split())[:100]

    def clean_persons(self):
        persons = self.cleaned_data.get('persons')
        if persons and persons < 1:
            raise ValidationError("Number of persons must be at least 1.")
        if persons and persons > 50:
            raise ValidationError("For groups larger than 50 persons, please contact us directly.")
        return persons
    
    def clean_date(self):
        booking_date = self.cleaned_data.get('date')
        if booking_date:
            if booking_date < date.today():
                raise ValidationError("Travel date cannot be in the past. Please select a future date.")
        return booking_date
    
    # clean_name / clean_email / clean_phone / clean_message come from AntiSpamFormMixin.

    def extra_spam_reasons(self):
        from .spamfilter import booking_history_reasons
        d = self.cleaned_data
        return booking_history_reasons(d.get('email'), d.get('name'), d.get('destination'))


#  contact
class ContactForm(AntiSpamFormMixin, forms.ModelForm):
    class Meta:
        model = Contact
        fields = ['name', 'email', 'subject', 'travel_date', 'message']
        widgets = {
            'travel_date': forms.DateInput(attrs={'class': 'form-control border-0', 'type': 'date', 'min': date.today().isoformat()}),
            'name': forms.TextInput(attrs={
                'class': 'form-control border-0',
                'placeholder': _('Your Name')
            }),
            'email': forms.EmailInput(attrs={
                'class': 'form-control border-0',
                'placeholder': _('Your Email')
            }),
            'subject': forms.TextInput(attrs={
                'class': 'form-control border-0',
                'placeholder': _('Subject')
            }),
            'message': forms.Textarea(attrs={
                'class': 'form-control border-0',
                'placeholder': _('Leave a message here'),
                'style': 'height: 160px'
            }),
        }
    
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields['travel_date'].required = False
        self.fields['travel_date'].label = _('When do you plan to travel? (optional)')

    def clean_travel_date(self):
        d = self.cleaned_data.get('travel_date')
        if d and d < date.today():
            raise ValidationError(_('Travel date cannot be in the past.'))
        return d

    # clean_name / clean_email / clean_subject / clean_message come from AntiSpamFormMixin.
