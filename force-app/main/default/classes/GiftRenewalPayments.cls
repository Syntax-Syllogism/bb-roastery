public with sharing class GiftRenewalPayments {
    @InvocableMethod(label='Charge Renewal Payment' description='Charges the renewal amount for each gift subscription.')
    public static void charge(List<Id> subscriptionIds) {
        // Demo stub: a real org would call the payment gateway here.
        for (Gift_Subscription__c sub : [SELECT Renewal_Amount__c FROM Gift_Subscription__c WHERE Id IN :subscriptionIds]) {
            if (sub.Renewal_Amount__c == null || sub.Renewal_Amount__c <= 0) {
                throw new PaymentException('Nothing to charge');
            }
        }
    }
    public class PaymentException extends Exception {}
}
