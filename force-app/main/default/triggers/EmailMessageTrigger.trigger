trigger EmailMessageTrigger on EmailMessage(
  before insert,
  after insert,
  after update,
  after delete,
  after undelete
) {
  TriggerHandler handler = new EmailMessageTriggerHandler();
  handler.run();
}
