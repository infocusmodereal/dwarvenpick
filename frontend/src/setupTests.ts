import '@testing-library/jest-dom';

// jsdom 27 hides closed popovers but lacks the API that opens them.
HTMLElement.prototype.showPopover ??= function () {
    this.style.display = 'block';
};
