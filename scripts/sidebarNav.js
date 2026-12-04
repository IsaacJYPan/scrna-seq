'use strict';

// Sidebar groups such as Explore and Results start collapsed. Open them, the
// way a person looking for a page would, before waiting on its link.
async function revealSidebarItem(page, button, timeout = 30_000) {
  await page.locator('aside').first().waitFor({ state: 'visible', timeout });
  if (!(await button.isVisible())) {
    // Role locators skip hidden links, so open every folded group instead of
    // searching for the one that holds this link.
    const folded = page.locator('aside button.nav-group-label[aria-expanded="false"]');
    for (let n = await folded.count(); n > 0; n -= 1) await folded.first().click();
  }
  await button.waitFor({ state: 'visible', timeout });
  return button;
}

module.exports = { revealSidebarItem };
