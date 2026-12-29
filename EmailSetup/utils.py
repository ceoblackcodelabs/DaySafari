import sib_api_v3_sdk
from sib_api_v3_sdk.rest import ApiException
from django.template.loader import render_to_string
import logging
from django.conf import settings
from django.utils import timezone
from django.shortcuts import get_object_or_404
from django.core.mail import EmailMultiAlternatives
from decouple import config
from django.utils.html import escape
import threading
from .models import CompanyProfile, EmailLog

# Remove this line - it's causing the error
# company = get_object_or_404(CompanyProfile, pk=1)

logger = logging.getLogger(__name__)

# Configure API key
configuration = sib_api_v3_sdk.Configuration()
configuration.api_key['api-key'] = config('BREVO_API_KEY', default='')

# Add this function to get company profile lazily
def get_company():
    """Get company profile with lazy loading to avoid import-time database queries"""
    try:
        return get_object_or_404(CompanyProfile, pk=1)
    except Exception as e:
        logger.warning(f"Could not load CompanyProfile: {e}")
        # Return a mock/default company for testing/migration
        return None

def send_transactional_email(to_email, to_name, subject, html_content):
    """Send transactional email using Brevo API"""
    try:
        api_instance = sib_api_v3_sdk.TransactionalEmailsApi(
            sib_api_v3_sdk.ApiClient(configuration)
        )

        send_smtp_email = sib_api_v3_sdk.SendSmtpEmail(
            to=[{'email': to_email, 'name': to_name}],
            sender={'email': 'daysafarisadventures103@gmail.com', 'name': 'Day Safaris Adventures'},
            subject=subject,
            html_content=html_content,
            reply_to={'email': 'sales@daysafarisadventures.co.ke', 'name': 'Day Safaris Support'}
        )

        api_response = api_instance.send_transac_email(send_smtp_email)
        logger.info(f"Email sent successfully! Message ID: {api_response.message_id}")
        _log_email(to_email, subject, 'sent')
        return True

    except Exception as e:  # ApiException, network errors, bad config...
        logger.info(f"Exception when sending email: {e}")
        _log_email(to_email, subject, f'failed: {e}'[:50])
        return False


def _log_email(recipient, subject, status):
    """Record every send attempt so a failed email is never silent."""
    try:
        EmailLog.objects.create(recipient=recipient[:254], subject=subject[:255], status=status)
    except Exception:
        logger.exception("Could not write EmailLog")


def forward_to_crm(lead):
    """Send a genuine lead to the CRM webhook (settings.CRM_WEBHOOK_URL, set in .env). Background, never raises, never blocks the form.

    Only the details the visitor typed are sent. Spam is never forwarded; guide leads are not forwarded by design.
    """
    url = getattr(settings, 'CRM_WEBHOOK_URL', '')
    company = get_company()
    if company is not None:                      # the admin setting wins: Company Profile > CRM webhook
        if not company.crm_webhook_active:
            return
        url = company.crm_webhook_url.strip() or url
    if not url.startswith('https://'):
        return

    def _send():
        import json
        import urllib.request
        try:
            kind = ('whatsapp_popup' if hasattr(lead, 'tour') else 'contact_message' if hasattr(lead, 'subject')
                    else f"{getattr(lead, 'booking_type', 'booking')}_enquiry")
            payload = {
                'source': 'daysafarisadventures.co.ke', 'type': kind, 'id': lead.pk,
                'name': getattr(lead, 'name', ''), 'email': getattr(lead, 'email', '') if '@' in (getattr(lead, 'email', '') or '') and 'example.com' not in getattr(lead, 'email', '') else '',
                'phone': getattr(lead, 'phone', '') or '', 'subject': getattr(lead, 'subject', '') or getattr(lead, 'tour', '') or '',
                'message': getattr(lead, 'message', '') or '', 'persons': getattr(lead, 'persons', None),
                'travel_date': str(getattr(lead, 'travel_date', None) or getattr(lead, 'date', '') or ''), 'interest': getattr(lead, 'item_name', '') or getattr(lead, 'tour', '') or '',
                'page': getattr(lead, 'page_url', '') or '', 'created_at': (getattr(lead, 'created_at', None) or timezone.now()).isoformat(),
            }
            req = urllib.request.Request(url, json.dumps(payload).encode(), {'Content-Type': 'application/json', 'User-Agent': 'DaySafaris/1.0'})
            with urllib.request.urlopen(req, timeout=8) as resp:
                resp.read(200)
        except Exception:
            logger.exception('CRM webhook failed for %s #%s', type(lead).__name__, getattr(lead, 'pk', '?'))

    threading.Thread(target=_send, daemon=True).start()


def handle_new_lead(lead, customer_email=None):
    """Single entry point after any public form is saved.

    1. Spam-classify the lead. Spam is quarantined (status Spam) and nobody is emailed.
    2. Otherwise notify staff, and optionally send the customer a confirmation, but
       only if the address passes the outbound-email caps (never mail arbitrary people).
    Returns True for a genuine lead, False for quarantined spam.
    """
    from ClientRequests.spamfilter import spam_reasons, can_email_customer
    reasons = spam_reasons(name=getattr(lead, 'name', ''), email=getattr(lead, 'email', ''),
                           subject=getattr(lead, 'subject', ''), message=getattr(lead, 'message', '') or '',
                           count_campaign=False)       # (the form already counted this one before saving)
    if reasons:
        from ClientRequests.antispam import trap
        is_contact = hasattr(lead, 'subject')
        kind = 'contact' if is_contact else ('hotel' if getattr(lead, 'booking_type', '') == 'hotel' else 'booking')
        msg = (getattr(lead, 'subject', '') + '\n' if is_contact else '') + (getattr(lead, 'message', '') or '')
        if trap(kind, reasons, getattr(lead, 'name', ''), getattr(lead, 'email', ''), getattr(lead, 'phone', ''), msg.strip()):
            lead.delete()                          # the bot trap keeps everything; the real lists stay clean
        else:
            lead.status = 'Spam' if is_contact else 'spam'
            lead.save(update_fields=['status'])
        logger.warning("Bot trap caught a %s: %s", kind, ', '.join(reasons))
        return False
    notify_staff_of_lead(lead)
    forward_to_crm(lead)
    if customer_email and can_email_customer(lead.email):
        threading.Thread(target=customer_email, args=(lead,), daemon=True).start()
    return True


def notify_staff_of_lead(lead):
    """Email the team the moment a lead (Bookings or Contact) arrives.

    Runs in a background thread so the visitor never waits on Brevo. Failures
    are logged in EmailLog and the lead itself is already saved.
    """
    def _send():
        try:
            company = get_company()
            to_email = company.booking_confirmation_email if company else 'info@daysafarisadventures.co.ke'
            is_booking = hasattr(lead, 'booking_type')
            if hasattr(lead, 'tour'):          # WhatsApp popup lead
                title = f"New WhatsApp lead: {lead.name} - {lead.tour or 'general enquiry'}"
                rows = [('Name', lead.name), ('WhatsApp / phone', lead.phone or '-'), ('Email', getattr(lead, 'email', '') or '-'), ('Service / tour', lead.tour or '-'),
                        ('Message', lead.message or '-'), ('Page', lead.page_url or '-')]
                body = ''.join(f"<tr><td style='padding:4px 12px 4px 0'><b>{escape(k)}</b></td>"
                               f"<td>{escape(str(v)).replace(chr(10), '<br>')}</td></tr>" for k, v in rows)
                digits = ''.join(c for c in lead.phone if c.isdigit())
                follow = f"<a href='https://wa.me/{digits}'>wa.me/{digits}</a>" if digits else escape(getattr(lead, 'email', ''))
                html = (f"<h3>{escape(title)}</h3><table>{body}</table><p>Follow up: {follow}</p>")
                send_transactional_email(to_email, 'Day Safaris Team', title, html)
                return
            if is_booking:
                title = f"New {lead.get_booking_type_display()} booking lead: {lead.item_name}"
                rows = [('Name', lead.name), ('Email', lead.email), ('Phone', lead.phone),
                        ('Interest', lead.item_name), ('Persons', lead.persons),
                        ('Date / check-in', lead.date), ('Check-out', lead.check_out or '-'),
                        *([('Children', lead.children_summary)] if lead.children_summary else []),
                        ('Message', lead.message or '-')]
            else:
                title = f"New contact message: {lead.subject}"
                rows = [('Name', lead.name), ('Email', lead.email), ('Subject', lead.subject),
                        ('Message', lead.message)]
            body = ''.join(f"<tr><td style='padding:4px 12px 4px 0'><b>{escape(k)}</b></td>"
                           f"<td>{escape(str(v)).replace(chr(10), '<br>')}</td></tr>" for k, v in rows)
            html = (f"<h3>{escape(title)}</h3><table>{body}</table>"
                    f"<p>Reply to the customer promptly: <a href='mailto:{escape(lead.email)}'>{escape(lead.email)}</a></p>")
            send_transactional_email(to_email, 'Day Safaris Team', title, html)
        except Exception:
            logger.exception("Lead notification failed for %r", lead)

    threading.Thread(target=_send, daemon=True).start()


def send_welcome_email(name="", email=""):
    """Send welcome email using template"""
    try:
        logger.info(f"Preparing to send welcome email to {email}...")
        html_content = render_to_string('Emails/welcome.html', {'name': name})
        return send_transactional_email(email, name, f"Welcome to Day Safaris Adventures, {name}! 🦁", html_content)
    except Exception as e:
        logger.info(f"Error: {e}")
        return False

# confirmation sent to client
def send_booking_confirmation(booking):
    """Send booking confirmation using template"""
    try:
        company = get_company()  # Get company here
        if not company:
            logger.info("Warning: Company profile not found, using default values")

        logger.info(f"Preparing to send booking confirmation email to {booking.email} for booking ID {booking.id}...")
        payment_link = f"{company.mpesa_payment_link if company else 'https://daysafarisadventures.co.ke'}/payment/from-bookings/{booking.id}/"
        context = {
            'payment_link': payment_link,
            'booking': booking,
            'company_phone': company.company_phone if company else '+254759379600',
            'company_whatsapp': company.company_whatsapp if company else '+254140936286',
            'company_email': company.booking_confirmation_email if company else 'info@daysafarisadventures.co.ke',
            'current_year': 2026
        }
        html_content = render_to_string('Emails/booking_confirmation.html', context)

        return send_transactional_email(
            booking.email,
            booking.name,
            f"Booking Confirmation - #{booking.id}",
            html_content
        )
    except Exception as e:
        logger.info(f"Error: {e}")
        return False

# booking confirmation sent to Days
def send_booking_verification(booking):
    """Send booking confirmation using template"""
    try:
        company = get_company()  # Get company here
        if not company:
            logger.info("Warning: Company profile not found, using default values")

        logger.info(f"Preparing to send booking Verification email to {company.booking_confirmation_email if company else 'info@daysafarisadventures.co.ke'} for booking ID {booking.id}...")
        mpesa_payment_link = f"{company.mpesa_payment_link if company else 'https://daysafarisadventures.co.ke'}/payment/from-bookings/{booking.id}/"
        price = booking.destination.price if booking.destination else 0
        total = booking.persons * (price or 0)
        context = {
            'payment_link': mpesa_payment_link,
            'booking': booking,
            'company_phone': company.company_phone if company else '+254759379600',
            'company_whatsapp': company.company_whatsapp if company else '+254140936286',
            'company_email': company.booking_confirmation_email if company else 'info@daysafarisadventures.co.ke',
            'current_year': 2026,

            # more
            'booking': booking,
            'total_price': total,
            'deposit_amount': total * 0.3,
            'balance_amount': total * 0.7,
            'tax_amount': 0.00,
            'discount_amount': 0.00,
            'grand_total': total,
        }
        html_content = render_to_string('Emails/bookings_verification.html', context)

        return send_transactional_email(
            company.booking_confirmation_email if company else 'info@daysafarisadventures.co.ke',
            booking.name,
            f"Booking Verification - #{booking.id}",
            html_content
        )
    except Exception as e:
        logger.info(f"Error: {e}")
        return False

def send_contact_response(contact):
    """Send contact response using template"""
    try:
        logger.info(f"Preparing to send contact response email to {contact.email}...")
        html_content = render_to_string('Emails/contact_response.html', {'contact': contact})
        return send_transactional_email(
            contact.email,
            contact.name,
            "We've received your message - Day Safaris Adventures",
            html_content
        )
    except Exception as e:
        logger.info(f"Error: {e}")
        return False

def reply_contact_via_email_at_admin(contact):
    '''from admin reply to client'''
    try:
        logger.info(f"Preparing to send contact response email to {contact.email}...")
        html_content = render_to_string('Emails/contact_response_admin.html', {'contact': contact})
        return send_transactional_email(
            contact.email,
            contact.name,
            f"Response to: {contact.subject} - Day Safaris Adventures",
            html_content
        )
    except Exception as e:
        logger.info(f"Error: {e}")
        return False

def send_test_email(email):
    """Send test email using template"""
    try:
        html_content = render_to_string('Emails/test_email.html', {'email': email})
        return send_transactional_email(email, "Test User", "Test Email - Day Safaris Adventures", html_content)
    except Exception as e:
        logger.info(f"Error: {e}")
        return False

def send_booking_reminder(booking):
    """Send booking reminder using template"""
    try:
        logger.info(f"Preparing to send booking reminder email to {booking.email} for booking ID {booking.id}...")
        from datetime import date
        days_left = (booking.date - date.today()).days if booking.date else 0
        html_content = render_to_string('Emails/booking_reminder.html', {
            'booking': booking,
            'days_left': days_left
        })
        return send_transactional_email(
            booking.email,
            booking.name,
            f"Reminder: Your Safari Adventure is Coming Soon!",
            html_content
        )
    except Exception as e:
        logger.info(f"Error: {e}")
        return False

def send_new_user_alert_to_admin(user):
    """Send alert email to admin when a new user registers"""
    try:
        company = get_company()  # Get company here
        if not company:
            logger.info("Warning: Company profile not found, using default values")

        logger.info(f"Preparing to send new user alert to admin...")

        # Get admin email from company profile or settings
        admin_email = company.booking_confirmation_email if company else 'info@daysafarisadventures.co.ke'

        context = {
            'user': user,
            'user_full_name': user.get_full_name() or user.username,
            'user_username': user.username,
            'user_email': user.email,
            'user_date_joined': user.date_joined,
            'user_is_active': user.is_active,
            'admin_panel_link': 'https://daysafarisadventures.co.ke/admin/auth/user/',
            'company_phone': company.company_phone if company else '+254759379600',
            'company_whatsapp': company.company_whatsapp if company else '+254140936286',
            'company_email': company.booking_confirmation_email if company else 'info@daysafarisadventures.co.ke',
            'current_year': timezone.now().year
        }

        html_content = render_to_string('Emails/new_user_alert.html', context)

        return send_transactional_email(
            admin_email,
            "Admin - Day Safaris Adventures",
            f"🔔 New User Registration Alert - {user.username}",
            html_content
        )
    except Exception as e:
        logger.info(f"Error sending new user alert email: {e}")
        return False