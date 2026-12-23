// Brewtiful Beans CheckR layer seed.
// Sets up the Wholesale Buyer Onboarding template, published v1, gate rule, and
// Daily Grind checklist on top of the core accounts without duplicating or
// deleting org samples. Resolves only the org-suffixed demo Alex Kim username.
String developerName = 'Wholesale_Buyer_Onboarding';
String demoMarker = '[bb-demo:wholesale-buyer-onboarding]';
String demoDescription = 'No beans ship on credit until the buyer is vetted. ' + demoMarker;

String orgIdClean = String.valueOf(UserInfo.getOrganizationId())
  .replaceAll('[^a-zA-Z0-9]', '')
  .toLowerCase();
String orgSuffix = orgIdClean.length() >= 8
  ? orgIdClean.substring(orgIdClean.length() - 8)
  : orgIdClean;
String alexUsername = 'alex.' + orgSuffix + '@brewtiful-beans.example';

List<User> alexUsers = [
  SELECT Id, Username
  FROM User
  WHERE Username = :alexUsername AND IsActive = true
  LIMIT 1
];
Id ownerId;
if (alexUsers.isEmpty()) {
  ownerId = UserInfo.getUserId();
  System.debug('Demo user ' + alexUsername + ' not found; assigning seeded demo accounts to running user.');
} else {
  ownerId = alexUsers[0].Id;
}

List<Account> coreAccounts = [
  SELECT Id, Demo_Key__c, Type, OwnerId
  FROM Account
  WHERE Demo_Key__c IN (
    'bb-acct-daily-grind',
    'bb-acct-copper-kettle',
    'bb-acct-harbor-roasters',
    'bb-acct-morning-ritual'
  )
];
Map<String, Account> byKey = new Map<String, Account>();
for (Account acct : coreAccounts) {
  byKey.put(acct.Demo_Key__c, acct);
}

// Reconcile the template and published version independently from checklist instances.
List<CKR_ChecklistTemplate__c> existingTemplates = [
  SELECT Id, CKR_Active__c, CKR_Description__c
  FROM CKR_ChecklistTemplate__c
  WHERE CKR_DeveloperName__c = :developerName
  LIMIT 1
];
CKR_ChecklistTemplate__c template;
Boolean templateCreated = false;
if (existingTemplates.isEmpty()) {
  template = new CKR_ChecklistTemplate__c(
    Name = 'Wholesale Buyer Onboarding',
    CKR_DeveloperName__c = developerName,
    CKR_SupportedObjectDeveloperName__c = 'Account',
    CKR_TargetObjectApiName__c = 'Account',
    CKR_Description__c = demoDescription,
    CKR_Active__c = true
  );
  insert template;
  templateCreated = true;
} else {
  template = existingTemplates[0];
  Boolean isDemoOwned = template.CKR_Description__c != null
    && template.CKR_Description__c.contains(demoMarker);
  if (!isDemoOwned) {
    throw new IllegalArgumentException(
      'CheckR template collision: "' + developerName
        + '" already exists and is not owned by Brewtiful Beans demo (missing marker '
        + demoMarker + '). Refusing to modify, publish, or activate it.'
    );
  }
}

List<CKR_ChecklistTemplateVersion__c> publishedVersions = [
  SELECT Id, CKR_Status__c, CKR_VersionNumber__c
  FROM CKR_ChecklistTemplateVersion__c
  WHERE CKR_ChecklistTemplate__c = :template.Id AND CKR_Status__c = 'Published'
  ORDER BY CKR_VersionNumber__c DESC
  LIMIT 1
];
CKR_ChecklistTemplateVersion__c publishedVersion;
if (publishedVersions.isEmpty()) {
  List<CKR_ChecklistTemplateVersion__c> draftVersions = [
    SELECT Id, CKR_Status__c, CKR_VersionNumber__c
    FROM CKR_ChecklistTemplateVersion__c
    WHERE CKR_ChecklistTemplate__c = :template.Id AND CKR_Status__c = 'Draft'
    ORDER BY CKR_VersionNumber__c DESC
    LIMIT 1
  ];
  CKR_ChecklistTemplateVersion__c v1;
  if (draftVersions.isEmpty()) {
    v1 = new CKR_ChecklistTemplateVersion__c(
      CKR_ChecklistTemplate__c = template.Id,
      CKR_Status__c = 'Draft',
      CKR_VersionNumber__c = 1,
      CKR_CompletionAccessMode__c = 'CustomPermission',
      CKR_CustomPermissionDeveloperName__c = 'BB_Credit_Vetting',
      CKR_Description__c = 'Credit vetting for new wholesale buyers.'
    );
    insert v1;
  } else {
    v1 = draftVersions[0];
  }

  if ([SELECT COUNT() FROM CKR_ChecklistTemplateItem__c WHERE CKR_ChecklistTemplateVersion__c = :v1.Id] == 0) {
    insert new List<CKR_ChecklistTemplateItem__c>{
      new CKR_ChecklistTemplateItem__c(
        CKR_ChecklistTemplateVersion__c = v1.Id,
        CKR_Label__c = 'Credit application received',
        CKR_Required__c = true,
        CKR_SortOrder__c = 1
      ),
      new CKR_ChecklistTemplateItem__c(
        CKR_ChecklistTemplateVersion__c = v1.Id,
        CKR_Label__c = 'Trade references checked',
        CKR_Required__c = true,
        CKR_SortOrder__c = 2
      ),
      new CKR_ChecklistTemplateItem__c(
        CKR_ChecklistTemplateVersion__c = v1.Id,
        CKR_Label__c = 'Credit limit approved',
        CKR_Required__c = true,
        CKR_SortOrder__c = 3
      )
    };
  }

  if ([SELECT COUNT() FROM CKR_ChecklistGateRule__c WHERE CKR_ChecklistTemplateVersion__c = :v1.Id] == 0) {
    insert new CKR_ChecklistGateRule__c(
      Name = 'Credit vetting before customer',
      CKR_ChecklistTemplateVersion__c = v1.Id,
      CKR_ProtectedActionType__c = 'SpecificFieldValueChange',
      CKR_TargetFieldApiName__c = 'Type',
      CKR_TargetValue__c = 'Customer - Direct',
      CKR_ErrorMessage__c = 'Credit vetting must be complete before Daily Grind becomes a customer.',
      CKR_SortOrder__c = 10
    );
  }

  new CKR_DefaultTemplateVersionService().publish(v1.Id);
  publishedVersion = v1;
} else {
  publishedVersion = publishedVersions[0];
}

// Reconcile desired Account Type and OwnerId values.
// If this template is already active with a published gate rule, pause only the
// demo-owned template during the update so reset/reseed can restore Customer - Direct
// accounts without bypassing unrelated org rules.
List<Account> toUpdate = new List<Account>();
Map<String, String> desiredTypes = new Map<String, String>{
  'bb-acct-daily-grind' => 'Prospect',
  'bb-acct-copper-kettle' => 'Customer - Direct',
  'bb-acct-harbor-roasters' => 'Customer - Direct',
  'bb-acct-morning-ritual' => 'Prospect'
};
for (String key : desiredTypes.keySet()) {
  if (byKey.containsKey(key)) {
    Account acct = byKey.get(key);
    String desiredType = desiredTypes.get(key);
    if (acct.Type != desiredType || acct.OwnerId != ownerId) {
      acct.Type = desiredType;
      acct.OwnerId = ownerId;
      toUpdate.add(acct);
    }
  }
}

Boolean needsTemplateReactivation = false;
if (!toUpdate.isEmpty()) {
  if (template.CKR_Active__c == true) {
    template.CKR_Active__c = false;
    update template;
    needsTemplateReactivation = true;
  }
  try {
    update toUpdate;
  } finally {
    if (needsTemplateReactivation || template.CKR_Active__c != true) {
      template.CKR_Active__c = true;
      update template;
    }
  }
} else if (template.CKR_Active__c != true) {
  template.CKR_Active__c = true;
  update template;
}

// Reconcile the Daily Grind onboarding checklist instance independently of template existence.
Boolean instanceCreated = false;
if (byKey.containsKey('bb-acct-daily-grind')) {
  String dailyGrindId = String.valueOf(byKey.get('bb-acct-daily-grind').Id);
  List<CKR_ChecklistInstance__c> existingInstances = [
    SELECT Id
    FROM CKR_ChecklistInstance__c
    WHERE CKR_ChecklistTemplate__c = :template.Id
      AND CKR_ParentObjectApiName__c = 'Account'
      AND CKR_ParentRecordId__c = :dailyGrindId
    LIMIT 1
  ];
  if (existingInstances.isEmpty()) {
    CKR_ChecklistInstanceCreateRequest request = new CKR_ChecklistInstanceCreateRequest();
    request.templateVersionId = publishedVersion.Id;
    request.parentRecordId = byKey.get('bb-acct-daily-grind').Id;
    request.parentObjectApiName = 'Account';
    request.dueDate = Date.today().addDays(7);
    CKR_ChecklistInstanceCreateResult result = new CKR_DefaultChecklistInstanceService().createFromTemplate(request);
    if (result == null || result.success != true) {
      throw new IllegalArgumentException(
        'Failed to create the checklist: '
          + (result == null ? 'unknown' : String.join(result.messages, ' | '))
      );
    }
    instanceCreated = true;
  }
}

System.debug(
  'CheckR seed reconciled: templateCreated=' + templateCreated
    + ', accountsUpdated=' + toUpdate.size()
    + ', instanceCreated=' + instanceCreated
);
