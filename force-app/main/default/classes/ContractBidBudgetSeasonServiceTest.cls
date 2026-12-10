@IsTest
private class ContractBidBudgetSeasonServiceTest {
  private static final List<String> MONTHS = new List<String>{
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December'
  };

  @TestSetup
  static void setup() {
    Profile standardProfile = [
      SELECT Id
      FROM Profile
      WHERE Name = 'Standard User'
      LIMIT 1
    ];

    User regionalManager = new User(
      FirstName = 'Regional',
      LastName = 'Manager',
      Email = 'budget.season.rm@example.com',
      Username = 'budget.season.rm.' +
        System.currentTimeMillis() +
        '@example.com',
      Alias = 'bsrm',
      ProfileId = standardProfile.Id,
      TimeZoneSidKey = 'America/Los_Angeles',
      LocaleSidKey = 'en_US',
      EmailEncodingKey = 'UTF-8',
      LanguageLocaleKey = 'en_US'
    );
    User automationUser = new User(
      FirstName = 'Premier Pool',
      LastName = 'Management',
      Email = 'budget.season.ppm@example.com',
      Username = 'budget.season.ppm.' +
        System.currentTimeMillis() +
        '@example.com',
      Alias = 'bsppm',
      ProfileId = standardProfile.Id,
      TimeZoneSidKey = 'America/Los_Angeles',
      LocaleSidKey = 'en_US',
      EmailEncodingKey = 'UTF-8',
      LanguageLocaleKey = 'en_US'
    );
    insert new List<User>{ regionalManager, automationUser };

    Account customer = new Account(Name = 'Budget Season Customer');
    insert customer;

    String currentMonth = MONTHS[Date.today().month() - 1];
    String otherMonth = MONTHS[Math.mod(Date.today().month(), 12)];

    insert new List<Contract_Bid__c>{
      new Contract_Bid__c(
        Name = 'Current Month Bid',
        Customer__c = customer.Id,
        Budget_Season__c = currentMonth,
        Lead_Owner__c = regionalManager.Id,
        Contract_Year__c = '2025-2026'
      ),
      new Contract_Bid__c(
        Name = 'Other Month Bid',
        Customer__c = customer.Id,
        Budget_Season__c = otherMonth,
        Lead_Owner__c = regionalManager.Id,
        Contract_Year__c = '2024-2025'
      ),
      new Contract_Bid__c(
        Name = 'Current Month No Owner',
        Customer__c = customer.Id,
        Budget_Season__c = currentMonth,
        Contract_Year__c = '2026-2027'
      )
    };
  }

  @IsTest
  static void createTasks_createsTaskOnlyForCurrentMonthWithRegionalManager() {
    User regionalManager = [
      SELECT Id
      FROM User
      WHERE Email = 'budget.season.rm@example.com'
      LIMIT 1
    ];
    Contract_Bid__c currentMonthBid = [
      SELECT Id
      FROM Contract_Bid__c
      WHERE
        Budget_Season__c = :MONTHS[Date.today().month() - 1]
        AND Lead_Owner__c = :regionalManager.Id
      LIMIT 1
    ];
    User automationUser = [
      SELECT Id
      FROM User
      WHERE Email = 'budget.season.ppm@example.com'
      LIMIT 1
    ];
    AutomationTaskCreator.automationUserIdOverride = automationUser.Id;

    Test.startTest();
    ContractBidBudgetSeasonService.createTasks();
    Test.stopTest();

    List<Task> tasks = [
      SELECT
        Id,
        OwnerId,
        WhatId,
        Subject,
        Description,
        Status,
        Priority,
        ActivityDate
      FROM Task
      WHERE WhatId IN (SELECT Id FROM Contract_Bid__c)
    ];

    System.assertEquals(
      1,
      tasks.size(),
      'Only the current-month bid with a Regional Manager should get a Task'
    );
    Task createdTask = tasks[0];
    System.assertEquals(regionalManager.Id, createdTask.OwnerId);
    System.assertEquals(currentMonthBid.Id, createdTask.WhatId);
    System.assertEquals('Not Started', createdTask.Status);
    System.assertEquals('Normal', createdTask.Priority);
    System.assertEquals(Date.today(), createdTask.ActivityDate);
    System.assertEquals('Time to Follow up', createdTask.Subject);
    System.assert(
      createdTask.Description.contains('It\'s time to reach out to this pool.'),
      'Description should contain the follow-up body'
    );
  }

  @IsTest
  static void createTasks_skipsBidsThatAlreadyHaveTaskThisMonth() {
    User automationUser = [
      SELECT Id
      FROM User
      WHERE Email = 'budget.season.ppm@example.com'
      LIMIT 1
    ];
    AutomationTaskCreator.automationUserIdOverride = automationUser.Id;

    ContractBidBudgetSeasonService.createTasks();

    Test.startTest();
    ContractBidBudgetSeasonService.createTasks();
    Test.stopTest();

    User regionalManager = [
      SELECT Id
      FROM User
      WHERE Email = 'budget.season.rm@example.com'
      LIMIT 1
    ];
    List<Task> tasks = [
      SELECT Id
      FROM Task
      WHERE
        WhatId IN (
          SELECT Id
          FROM Contract_Bid__c
          WHERE
            Budget_Season__c = :MONTHS[Date.today().month() - 1]
            AND Lead_Owner__c = :regionalManager.Id
        )
        AND Subject = :ContractBidBudgetSeasonService.TASK_SUBJECT
    ];
    System.assertEquals(
      1,
      tasks.size(),
      'Second run in the same month must not create duplicate Tasks'
    );
  }

  @IsTest
  static void scheduler_executesCreateTasks() {
    User automationUser = [
      SELECT Id
      FROM User
      WHERE Email = 'budget.season.ppm@example.com'
      LIMIT 1
    ];
    AutomationTaskCreator.automationUserIdOverride = automationUser.Id;
    User regionalManager = [
      SELECT Id
      FROM User
      WHERE Email = 'budget.season.rm@example.com'
      LIMIT 1
    ];

    Test.startTest();
    ContractBidBudgetSeasonScheduler.scheduleMonthly();
    Test.stopTest();

    List<Task> tasks = [
      SELECT Id
      FROM Task
      WHERE
        WhatId IN (
          SELECT Id
          FROM Contract_Bid__c
          WHERE
            Budget_Season__c = :MONTHS[Date.today().month() - 1]
            AND Lead_Owner__c = :regionalManager.Id
        )
    ];
    System.assertEquals(
      1,
      tasks.size(),
      'Scheduler should create the Regional Manager Task'
    );

    List<CronTrigger> jobs = [
      SELECT Id, CronExpression
      FROM CronTrigger
      WHERE CronJobDetail.Name = :ContractBidBudgetSeasonScheduler.JOB_NAME
    ];
    System.assertEquals(1, jobs.size(), 'Exactly one named monthly job');
    System.assertEquals(
      ContractBidBudgetSeasonScheduler.CRON_MONTHLY,
      jobs[0].CronExpression
    );
  }

  @IsTest
  static void scheduleMonthly_replacesExistingJob() {
    Test.startTest();
    Id firstJobId = ContractBidBudgetSeasonScheduler.scheduleMonthly();
    Id secondJobId = ContractBidBudgetSeasonScheduler.scheduleMonthly();
    Test.stopTest();

    System.assertNotEquals(
      firstJobId,
      secondJobId,
      'Reschedule should replace the previous CronTrigger'
    );
    List<CronTrigger> jobs = [
      SELECT Id
      FROM CronTrigger
      WHERE CronJobDetail.Name = :ContractBidBudgetSeasonScheduler.JOB_NAME
    ];
    System.assertEquals(1, jobs.size());
    System.assertEquals(secondJobId, jobs[0].Id);
  }
}
