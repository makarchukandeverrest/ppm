import { LightningElement, wire, track, api } from 'lwc';
import getAccountsWithFiles from '@salesforce/apex/AccountFilesController.getAccountsWithFiles';
import getFilterOptions from '@salesforce/apex/AccountFilesController.getFilterOptions';
import sendEnvelopeWithSignature from '@salesforce/apex/DocuSignDfsleEnvelopeService.sendEnvelopeWithSignature';
import getPremierPoolTemplatesForUi from '@salesforce/apex/ContractMassSendController.getPremierPoolTemplatesForUi';
import { CloseActionScreenEvent } from 'lightning/actions';

import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { NavigationMixin } from 'lightning/navigation';

export default class ContractsSendSelector extends NavigationMixin(LightningElement) {
    @track accountsWithFiles;
    @track allAccountsWithFiles; // Store original data for reference
    error;
    @track isUpdating = false;
    @track isSending = false;
    @track statusMessage = '';
    @track statusVariant = 'info';
    @track showConfirmationModal = false;
    @track emailTemplateOptions = [];
    selectedEmailTemplateId;
    emailSubject = '';
    emailBody = '';
    @api recordId;
    @api availableActions;
    // Must not stay undefined — LWC @wire skips Apex if any reactive param is undefined
    // (breaks Record Action / single Contract Bid detail page where only recordId is set).
    _recordIds = null;
    _hasBooted = false;
    _urlRecordId;
    _userSetYear = false;

    @api
    get recordIds() {
        return this._recordIds;
    }
    set recordIds(value) {
        this._recordIds = value == null ? null : value;
        if (!this._userSetYear) {
            this.contractYearFilter = this._getCurrentContractYear();
        }
        if (this._hasBooted) {
            this.loadAccounts();
        }
    }

    // Filter state
    @track selectedRegionalManager = '';
    @track selectedManagementCompany = '';
    @track customerNameFilter = '';
    @track contractYearFilter = String(new Date().getFullYear() + 1);

    // Automatic Reminders
    @track automaticReminderValue = '';
    @track customReminderDays = '';
    automaticReminderOptions = [
        { label: 'Every day', value: '1' },
        { label: 'Every 2 days', value: '2' },
        { label: 'Every 3 days', value: '3' },
        { label: 'Every 4 days', value: '4' },
        { label: 'Every 5 days', value: '5' },
        { label: 'Every 6 days', value: '6' },
        { label: 'Every 7 days', value: '7' },
        { label: 'Custom', value: 'custom' }
    ];

    // Expiration (default date = today + 120 days)
    @track envelopeExpiresDate = '';
    envelopeExpiresMinDate = '2026-02-09';
    @track daysBeforeExpires = '120';

    // Filter options
    @track regionalManagerOptions = [];
    @track managementCompanyOptions = [];
    @track filtersLoaded = false;

    connectedCallback() {
        this._hasBooted = true;
        // Fallback when not on record Quick Action (e.g. custom tab / URL open).
        if (!this.recordId) {
            const urlParams = new URLSearchParams(window.location.search);
            this._urlRecordId =
                urlParams.get('recordId') || urlParams.get('c__recordId');
        }
        console.log('[SendContracts] boot', this.effectiveRecordId, JSON.stringify(this.recordIds || null));
        // Default envelope expires = today + default days (120), not before min date
        const days = parseInt(this.daysBeforeExpires, 10) || 120;
        const computed = this._datePlusDays(new Date(), days);
        this.envelopeExpiresDate = computed >= this.envelopeExpiresMinDate
            ? computed
            : this.envelopeExpiresMinDate;
        if (!this._userSetYear) {
            this.contractYearFilter = this._getCurrentContractYear();
        }
        this.loadEmailTemplates();
        this.loadAccounts();
    }

    async loadEmailTemplates() {
        try {
            const templates = await getPremierPoolTemplatesForUi();
            this.emailTemplateOptions = (templates || []).map((t) => ({
                label: t.name,
                value: t.id
            }));
        } catch (e) {
            this.emailTemplateOptions = [];
            console.error('[SendContracts] loadEmailTemplates', e);
        }
    }

    handleEmailTemplateChange(event) {
        const { templateId, subject, body } = event.detail || {};
        this.selectedEmailTemplateId = templateId;
        this.emailSubject = subject || '';
        this.emailBody = body || '';
    }

    get effectiveRecordId() {
        return this.recordId || this._urlRecordId;
    }

    _getCurrentContractYear() {
        return String(new Date().getFullYear() + 1);
    }

    _datePlusDays(date, days) {
        const d = new Date(date);
        d.setDate(d.getDate() + days);
        return d.toISOString().slice(0, 10);
    }

    _computeExpiresDateFromDays(days) {
        if (!days || isNaN(parseInt(days, 10))) return '';
        const computed = this._datePlusDays(new Date(), parseInt(days, 10));
        return computed >= this.envelopeExpiresMinDate ? computed : this.envelopeExpiresMinDate;
    }

    _computeDaysFromExpiresDate(dateStr) {
        if (!dateStr || typeof dateStr !== 'string') return '';
        const exp = new Date(dateStr + 'T12:00:00');
        const today = new Date();
        today.setHours(12, 0, 0, 0);
        exp.setHours(12, 0, 0, 0);
        const diffMs = exp.getTime() - today.getTime();
        const diffDays = Math.round(diffMs / (24 * 60 * 60 * 1000));
        return diffDays < 1 ? '1' : String(diffDays);
    }

    // Load filter options
    @wire(getFilterOptions)
    wiredFilterOptions({ error, data }) {
        if (data) {
            // Add empty option at the beginning for each filter
            this.regionalManagerOptions = [
                { label: '-- All --', value: '' },
                ...data.regionalManagers.map(opt => ({ label: opt.label, value: opt.value }))
            ];
            this.managementCompanyOptions = [
                { label: '-- All --', value: '' },
                ...(data.managementCompanies || []).map(opt => ({ label: opt.label, value: opt.value }))
            ];
            this.filtersLoaded = true;
        } else if (error) {
            console.error('Error loading filter options:', error);
        }
    }

    async loadAccounts() {
        this.isUpdating = true;
        try {
            const data = await getAccountsWithFiles({
                recordId: this.effectiveRecordId,
                recordIds: this.recordIds,
                regionalManagerId: this.selectedRegionalManager,
                managementCompanyId: this.selectedManagementCompany,
                customerName: this.customerNameFilter,
                contractYear: this.contractYearFilter
            });
            console.log(
                '[SendContracts] loaded',
                JSON.stringify({
                    recordId: this.effectiveRecordId,
                    recordIds: this.recordIds,
                    rows: Array.isArray(data) ? data.length : 0
                })
            );
            this.accountsWithFiles = this._enrichAccountsWithReminders(Array.isArray(data) ? data : []);
            this.allAccountsWithFiles = this.accountsWithFiles;

            if (Array.isArray(data) && data.length === 0 && !this.hasActiveFilters) {
                this.dispatchEvent(
                    new ShowToastEvent({
                        title: 'Info',
                        message: 'No contracts found with active stages or no files attached.',
                        variant: 'info',
                        mode: 'dismissable'
                    })
                );
            }
        } catch (error) {
            console.error('[SendContracts] load error', error);
            this.dispatchEvent(
                new ShowToastEvent({
                    title: 'Error',
                    message: error?.body?.message || 'Failed to load contracts',
                    variant: 'error',
                    mode: 'dismissable'
                })
            );
        } finally {
            this.isUpdating = false;
        }
    }

    // Check if any filters are active
    get hasActiveFilters() {
        const yearIsCustom = this.contractYearFilter
            && this.contractYearFilter !== this._getCurrentContractYear();

        return this.selectedRegionalManager ||
               this.selectedManagementCompany ||
               this.customerNameFilter ||
               yearIsCustom;
    }

    // Getter for disabling Clear Filters button
    get hasNoActiveFilters() {
        return !this.hasActiveFilters;
    }

    // Getter for showing "no results" message with filters
    get showNoResultsWithFilters() {
        return this.hasActiveFilters && 
               this.accountsWithFiles && 
               this.accountsWithFiles.length === 0;
    }

    get showCustomReminderInput() {
        return this.automaticReminderValue === 'custom';
    }

    get statusClass() {
        const theme = this.statusVariant === 'success'
            ? 'slds-theme_success'
            : this.statusVariant === 'error'
                ? 'slds-theme_error'
                : 'slds-theme_info';
        return `slds-notify slds-notify_alert ${theme} slds-m-around_medium`;
    }

    get isInFlow() {
        const actions = this.availableActions || [];
        return actions.includes('FINISH')
            || actions.includes('NEXT')
            || (this.recordIds && this.recordIds.length > 0);
    }

    delay(ms) {
        // Intentional pause between send batches / UI status updates.
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    _enrichAccountsWithReminders(accounts) {
        const mainValue = this.automaticReminderValue || '';
        const mainCustomDays = mainValue === 'custom' ? (this.customReminderDays || '') : '';
        const mainEnvelopeDate = this.envelopeExpiresDate || '';
        const mainDaysBefore = this.daysBeforeExpires || '120';

        return accounts.map(acc => {
            // Prefer the flattened DTO ebdDueDate, but fall back to the
            // Contract_Bid__c.EBD_Due_Date__c if needed.
            const ebdDate =
                acc.ebdDueDate ||
                (acc.contract && acc.contract.EBD_Due_Date__c) ||
                '';
                console.log('EBD DATE '+ebdDate);
                
            // If we have an EBD due date, use that date as the default
            // envelope expiry for this row and derive the number of days
            // from today up to that date. Otherwise fall back to the
            // component‑level defaults.
            const accountEnvelopeDate = ebdDate || mainEnvelopeDate;
            const accountDaysBefore = accountEnvelopeDate
                ? this._computeDaysFromExpiresDate(accountEnvelopeDate)
                : mainDaysBefore;

            return {
                ...acc,
                reminderValue: mainValue,
                reminderCustomDays: mainCustomDays,
                reminderIsCustom: mainValue === 'custom',
                envelopeExpiresDate: accountEnvelopeDate,
                daysBeforeExpires: accountDaysBefore
            };
        });
    }

    _syncAllAccountsReminderToMain() {
        if (!this.accountsWithFiles || !Array.isArray(this.accountsWithFiles)) return;
        const mainValue = this.automaticReminderValue;
        const mainCustomDays = this.automaticReminderValue === 'custom' ? this.customReminderDays : '';
        this.accountsWithFiles = this.accountsWithFiles.map(acc => ({
            ...acc,
            reminderValue: mainValue,
            reminderCustomDays: mainCustomDays,
            reminderIsCustom: mainValue === 'custom'
        }));
    }

    _syncAllAccountsExpirationToMain() {
        if (!this.accountsWithFiles || !Array.isArray(this.accountsWithFiles)) return;
        const mainDate = this.envelopeExpiresDate || '';
        const mainDays = this.daysBeforeExpires || '';
        this.accountsWithFiles = this.accountsWithFiles.map(acc => ({
            ...acc,
            envelopeExpiresDate: mainDate,
            daysBeforeExpires: mainDays
        }));
    }

    // Handle filter changes
    handleAutomaticReminderChange(event) {
        this.automaticReminderValue = event.detail.value;
        if (this.automaticReminderValue !== 'custom') {
            this.customReminderDays = '';
        }
        this._syncAllAccountsReminderToMain();
    }

    handleCustomReminderDaysChange(event) {
        const val = event.detail.value;
        if (val === '' || val === undefined) {
            this.customReminderDays = '';
            return;
        }
        const num = parseInt(val, 10);
        this.customReminderDays = isNaN(num) ? '' : String(Math.max(1, num));
        this._syncAllAccountsReminderToMain();
    }

    handleAccountReminderChange(event) {
        const accountId = event.target.dataset.accountId;
        const value = event.detail.value || '';
        let updatedAccounts = JSON.parse(JSON.stringify(this.accountsWithFiles));
        updatedAccounts.forEach(acc => {
            if (acc.accountId === accountId) {
                acc.reminderValue = value;
                acc.reminderIsCustom = value === 'custom';
                if (value !== 'custom') acc.reminderCustomDays = '';
            }
        });
        this.accountsWithFiles = updatedAccounts;
    }

    handleAccountReminderCustomDaysChange(event) {
        const accountId = event.target.dataset.accountId;
        const val = event.detail.value;
        const num = (val === '' || val === undefined) ? '' : parseInt(val, 10);
        const str = (num === '' || isNaN(num)) ? '' : String(Math.max(1, num));
        let updatedAccounts = JSON.parse(JSON.stringify(this.accountsWithFiles));
        updatedAccounts.forEach(acc => {
            if (acc.accountId === accountId) acc.reminderCustomDays = str;
        });
        this.accountsWithFiles = updatedAccounts;
    }

    handleEnvelopeExpiresChange(event) {
        this.envelopeExpiresDate = event.detail.value || '';
        this.daysBeforeExpires = this.envelopeExpiresDate ? this._computeDaysFromExpiresDate(this.envelopeExpiresDate) : '';
        this._syncAllAccountsExpirationToMain();
    }

    handleDaysBeforeExpiresChange(event) {
        const val = event.detail.value;
        if (val === '' || val === undefined) {
            this.daysBeforeExpires = '';
            this.envelopeExpiresDate = '';
        } else {
            const num = parseInt(val, 10);
            this.daysBeforeExpires = isNaN(num) ? '' : String(Math.max(1, num));
            this.envelopeExpiresDate = this._computeExpiresDateFromDays(this.daysBeforeExpires);
        }
        this._syncAllAccountsExpirationToMain();
    }

    handleAccountEnvelopeExpiresChange(event) {
        const accountId = event.target.dataset.accountId;
        const value = event.detail.value || '';
        const daysStr = value ? this._computeDaysFromExpiresDate(value) : '';
        let updatedAccounts = JSON.parse(JSON.stringify(this.accountsWithFiles));
        updatedAccounts.forEach(acc => {
            if (acc.accountId === accountId) {
                acc.envelopeExpiresDate = value;
                acc.daysBeforeExpires = daysStr;
            }
        });
        this.accountsWithFiles = updatedAccounts;
    }

    handleAccountDaysBeforeExpiresChange(event) {
        const accountId = event.target.dataset.accountId;
        const val = event.detail.value;
        const str = (val === '' || val === undefined) ? '' : String(Math.max(1, parseInt(val, 10) || 1));
        const newDate = str ? this._computeExpiresDateFromDays(str) : '';
        let updatedAccounts = JSON.parse(JSON.stringify(this.accountsWithFiles));
        updatedAccounts.forEach(acc => {
            if (acc.accountId === accountId) {
                acc.daysBeforeExpires = str;
                acc.envelopeExpiresDate = newDate;
            }
        });
        this.accountsWithFiles = updatedAccounts;
    }
    handleRegionalManagerChange(event) {
        this.selectedRegionalManager = event.detail.value;
        this.loadAccounts();
    }

    handleManagementCompanyChange(event) {
        this.selectedManagementCompany = event.detail.value;
        this.loadAccounts();
    }

    handleCustomerNameChange(event) {
        this.customerNameFilter = event.detail.value;
        this.loadAccounts();
    }

    handleContractYearChange(event) {
        const val = (event.detail.value || '').replace(/\D/g, '');
        if (!val) {
            this._userSetYear = false;
            this.contractYearFilter = this._getCurrentContractYear();
            this.loadAccounts();
            return;
        }
        this._userSetYear = true;
        this.contractYearFilter = val.slice(0, 4);
        this.loadAccounts();
    }

    // Clear all filters
    clearFilters() {
        this.selectedRegionalManager = '';
        this.selectedManagementCompany = '';
        this.customerNameFilter = '';
        this._userSetYear = false;
        this.contractYearFilter = this._getCurrentContractYear();
        this.loadAccounts();
    }

    // Getter: returns only accounts that have selected files
    get selectedFilesForModal() {
        if (!this.accountsWithFiles) return [];
        
        return this.accountsWithFiles
            .map(acc => {
                const selectedFiles = acc.files.filter(file => file.ToSent);
                if (selectedFiles.length > 0) {
                    return {
                        accountId: acc.accountId,
                        accountName: acc.accountName,
                        newClient: acc.newClient,
                        selectedFiles: selectedFiles
                    };
                }
                return null;
            })
            .filter(acc => acc !== null);
    }

    // Getter: check if any files are selected
    get hasSelectedFiles() {
        return this.selectedFilesForModal.length > 0;
    }

    // Getter: for disabling send button when no files selected
    get noFilesSelected() {
        return !this.hasSelectedFiles;
    }

    // Open confirmation modal
    openConfirmationModal() {
        this.showConfirmationModal = true;
    }

    // Close confirmation modal
    closeConfirmationModal() {
        this.showConfirmationModal = false;
    }

    // Handle file preview - opens file in new browser tab
    handlePreviewFile(event) {
        const fileId = event.target.dataset.fileId || event.currentTarget.dataset.fileId;
        
        if (!fileId) {
            console.error('No file ID found for preview');
            return;
        }

        // Open Salesforce file preview in new tab
        this[NavigationMixin.GenerateUrl]({
            type: 'standard__namedPage',
            attributes: {
                pageName: 'filePreview'
            },
            state: {
                selectedRecordId: fileId
            }
        }).then(url => {
            window.open(url, '_blank');
        });
    }

    // Confirm and submit files
    async handleConfirmSubmit() {
        this.closeConfirmationModal();
        await this.handleSubmit();
    }

    handleCheckboxChange(event) {
        const accountId = event.target.dataset.accountId;
        const fileId = event.target.dataset.fileId;
        const checked = event.target.checked;
        const fieldName = event.target.name;
        
        // Create a deep copy so reactivity works
        let updatedAccounts = JSON.parse(JSON.stringify(this.accountsWithFiles));

        updatedAccounts.forEach(account => {
            if (account.accountId === accountId) {
                if (fieldName === 'newClient') {
                    account.newClient = checked;
                }
                account.files.forEach(file => {
                    if (file.Id === fileId) {
                        file.ToSent = checked;
                    }
                });
            }
        });
        this.accountsWithFiles = updatedAccounts;
    }

    async handleUpdate() {
        console.log('[SendContracts] update', this.effectiveRecordId, JSON.stringify(this.recordIds || null));
        await this.loadAccounts();
    }

    async handleSubmit() {
        this.closeConfirmationModal();
        this.isSending = true;
        this.statusMessage = 'Sending envelopes...';
        this.statusVariant = 'info';
        try {
            const payload = this.accountsWithFiles.map(acc => ({
                ...acc,
                reminderValue: acc.reminderValue === 'custom' ? (acc.reminderCustomDays || '') : (acc.reminderValue || '')
            }));
            console.log(JSON.stringify(payload));

            await sendEnvelopeWithSignature({
                accountsWithFilesJSON: JSON.stringify(payload),
                emailTemplateId: this.selectedEmailTemplateId || null,
                emailSubject: this.selectedEmailTemplateId
                    ? this.emailSubject || null
                    : null,
                emailBody: this.selectedEmailTemplateId
                    ? this.emailBody || null
                    : null
            });

            const sentCount = this.selectedFilesForModal.length;
            this.statusMessage = sentCount === 1
                ? 'Contract envelope sent.'
                : sentCount + ' contract envelopes sent.';
            this.statusVariant = 'success';
            this.isSending = false;

            this.dispatchEvent(new ShowToastEvent({
                title: 'Success',
                message: this.statusMessage,
                variant: 'success',
                mode: 'sticky'
            }));

            if (this.isInFlow) {
                await this.delay(2000);
            }
            this.closeAfterSuccess();
        } catch (error) {
            console.error(error);
            this.isSending = false;
            this.statusMessage = error?.body?.message || error.message || 'Failed to send contracts.';
            this.statusVariant = 'error';
            this.dispatchEvent(new ShowToastEvent({
                title: 'Error',
                message: this.statusMessage,
                variant: 'error',
                mode: 'sticky'
            }));
        }
    }

    closeAfterSuccess() {
        if (this.isInFlow) {
            const listUrl = '/lightning/o/Contract_Bid__c/list';
            (window.top || window).location.assign(listUrl);
            return;
        }

        this.dispatchEvent(new CloseActionScreenEvent());
        this[NavigationMixin.Navigate]({
            type: 'standard__objectPage',
            attributes: {
                objectApiName: 'Contract_Bid__c',
                actionName: 'list'
            }
        });
    }
}