public with sharing class EmailMessageSourceService {
  public static final String SOURCE_MASS_SEND = 'MassSend';
  public static final String SOURCE_OUTLOOK = 'Outlook';
  public static final String SOURCE_INDIVIDUAL = 'Individual';
  public static final String SOURCE_DOCUSIGN = 'DocuSign';

  private static Boolean massSendContext = false;

  public static void markMassSend() {
    massSendContext = true;
  }

  public static void clearMassSend() {
    massSendContext = false;
  }

  public static Boolean isMassSend() {
    return massSendContext;
  }

  public static void setEmailSource(List<EmailMessage> emailMessages) {
    if (emailMessages == null || emailMessages.isEmpty()) {
      return;
    }

    for (EmailMessage em : emailMessages) {
      if (em == null || em.Email_Source__c != null) {
        continue;
      }

      if (massSendContext) {
        em.Email_Source__c = SOURCE_MASS_SEND;
      } else if (
        em.Email_Platform__Email_Thread__c != null ||
        em.Email_Platform__SynchedMessage__c == true
      ) {
        em.Email_Source__c = SOURCE_OUTLOOK;
      } else {
        em.Email_Source__c = SOURCE_INDIVIDUAL;
      }
    }
  }
}
