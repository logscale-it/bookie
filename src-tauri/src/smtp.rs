//! Invoice mail over the user's own SMTP server (local mode; in cloud mode
//! clankbook-server sends). `build` is pure; `send` does the network part and
//! must run inside `run_blocking`. The password comes from the OS keyring
//! (`smtp_send` in lib.rs) and never from JS.

use std::time::Duration;

use base64::Engine;
use lettre::message::{header::ContentType, Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{Message, SmtpTransport, Transport};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtpMail {
    pub host: String,
    pub port: u16,
    /// "tls" = TLS from the first byte (port 465); anything else STARTTLS (587).
    pub security: String,
    /// Empty: no login (a relay on the local network).
    pub username: String,
    pub from_name: String,
    pub from_email: String,
    pub to: String,
    pub subject: String,
    pub text: String,
    pub attachments: Vec<SmtpAttachment>,
}

#[derive(Deserialize)]
pub struct SmtpAttachment {
    pub filename: String,
    /// base64
    pub content: String,
}

/// The message with a blind copy to the sender: SMTP leaves nothing in the
/// mailbox's "Sent" folder, the copy is the user's record.
pub fn build(mail: &SmtpMail) -> Result<Message, String> {
    let from = Mailbox::new(
        Some(mail.from_name.trim().to_string()).filter(|n| !n.is_empty()),
        mail.from_email
            .trim()
            .parse()
            .map_err(|e| format!("Absenderadresse ungültig: {e}"))?,
    );
    let to: Mailbox = mail
        .to
        .trim()
        .parse()
        .map_err(|e| format!("Empfängeradresse ungültig: {e}"))?;
    let mut body = MultiPart::mixed().singlepart(SinglePart::plain(mail.text.clone()));
    for a in &mail.attachments {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&a.content)
            .map_err(|e| format!("Anhang {}: {e}", a.filename))?;
        let mime = if a.filename.ends_with(".pdf") {
            "application/pdf"
        } else {
            "application/xml"
        };
        body = body.singlepart(
            Attachment::new(a.filename.clone())
                .body(bytes, ContentType::parse(mime).map_err(|e| e.to_string())?),
        );
    }
    Message::builder()
        .from(from.clone())
        .to(to)
        .bcc(from)
        .subject(mail.subject.as_str())
        .multipart(body)
        .map_err(|e| e.to_string())
}

pub fn send(mail: &SmtpMail, password: Option<String>) -> Result<(), String> {
    let message = build(mail)?;
    let host = mail.host.trim();
    let mut transport = if mail.security == "tls" {
        SmtpTransport::relay(host)
    } else {
        SmtpTransport::starttls_relay(host)
    }
    .map_err(|e| format!("SMTP-Server ungültig: {e}"))?
    .port(mail.port)
    .timeout(Some(Duration::from_secs(30)));
    if !mail.username.trim().is_empty() {
        let password = password.ok_or("Kein SMTP-Passwort hinterlegt (Einstellungen → E-Mail).")?;
        transport = transport.credentials(Credentials::new(mail.username.trim().into(), password));
    }
    transport
        .build()
        .send(&message)
        .map(|_| ())
        .map_err(|e| format!("SMTP-Versand fehlgeschlagen: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mail() -> SmtpMail {
        SmtpMail {
            host: "smtp.example.com".into(),
            port: 587,
            security: "starttls".into(),
            username: "u".into(),
            from_name: "Firma Müller".into(),
            from_email: "buero@example.com".into(),
            to: "kunde@example.org".into(),
            subject: "Rechnung RE-1".into(),
            text: "Guten Tag".into(),
            attachments: vec![
                SmtpAttachment {
                    filename: "Rechnung-RE-1.pdf".into(),
                    content: base64::engine::general_purpose::STANDARD.encode(b"%PDF-1.7"),
                },
                SmtpAttachment {
                    filename: "Rechnung-RE-1.xml".into(),
                    content: base64::engine::general_purpose::STANDARD.encode(b"<xml/>"),
                },
            ],
        }
    }

    #[test]
    fn message_carries_both_files_and_a_hidden_copy_to_the_sender() {
        let m = build(&mail()).unwrap();
        let raw = String::from_utf8(m.formatted()).unwrap();
        assert!(raw.contains("To: kunde@example.org"));
        assert!(raw.contains("Content-Type: application/pdf"));
        assert!(raw.contains("filename=\"Rechnung-RE-1.pdf\""));
        assert!(raw.contains("Content-Type: application/xml"));
        // The copy travels in the envelope only, the recipient never sees it.
        assert!(!raw.contains("Bcc"));
        let rcpt: Vec<String> = m.envelope().to().iter().map(|a| a.to_string()).collect();
        assert_eq!(rcpt, ["kunde@example.org", "buero@example.com"]);
    }

    #[test]
    fn bad_addresses_and_attachments_are_refused_before_any_connection() {
        let mut m = mail();
        m.to = "kunde".into();
        assert!(build(&m).unwrap_err().starts_with("Empfängeradresse"));
        let mut m = mail();
        m.attachments[0].content = "not base64!".into();
        assert!(build(&m)
            .unwrap_err()
            .starts_with("Anhang Rechnung-RE-1.pdf"));
    }

    #[test]
    fn login_without_a_stored_password_fails_before_any_connection() {
        assert!(send(&mail(), None).unwrap_err().contains("SMTP-Passwort"));
    }
}
