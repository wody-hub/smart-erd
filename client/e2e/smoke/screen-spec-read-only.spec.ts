import { expect, test, type Page } from '@playwright/test';
import {
  getE2EProvisioningConfig,
  loginViaUi,
  provisionCollaborationFixture,
  provisionTeamMember,
} from '../shared/diagram-e2e';
import {
  createMaster,
  dragMasterToCanvas,
  openScreenSpecDocumentSession,
} from '../shared/screen-spec-e2e';

/** Refresh the role query for the current page without interrupting the open editor. */
async function refreshRole(page: Page, teamId: number): Promise<void> {
  await page.evaluate(async (id) => {
    const queryClientModule = '/src/lib/query-client.ts';
    const { queryClient } = await import(queryClientModule);
    await queryClient.invalidateQueries({ queryKey: ['teams', String(id), 'myRole'], exact: true });
  }, teamId);
}

test('screen spec permission changes cancel open edits and preserve browsing @smoke', async ({
  browser,
  request,
}) => {
  const config = getE2EProvisioningConfig();
  const { loginId, password, target } = await provisionCollaborationFixture(config, {
    pluginId: 'screen-spec',
  });
  const ownerContext = await browser.newContext();
  const memberContext = await browser.newContext();
  try {
    const ownerToken = await loginViaUi(await ownerContext.newPage(), {
      ...config,
      loginId,
      password,
    });
    const member = await provisionTeamMember(config, ownerToken, target.teamId, 'MEMBER');
    const membersUrl = `${config.apiBaseUrl}/teams/${target.teamId}/members`;
    const headers = { Authorization: `Bearer ${ownerToken}` };
    const members = (await (await request.get(membersUrl, { headers })).json()) as Array<{
      loginId: string;
      userId: number;
    }>;
    const memberId = members.find((candidate) => candidate.loginId === member.loginId)?.userId;
    expect(memberId).toBeDefined();

    const page = await openScreenSpecDocumentSession(
      memberContext,
      config,
      member.loginId,
      member.password,
      target,
    );
    /** Apply a role change on the server and wait for the current editor to observe it. */
    const changeRole = async (role: 'MEMBER' | 'VIEWER') => {
      const response = await request.patch(`${membersUrl}/${memberId}`, {
        headers,
        data: { role },
      });
      expect(response.ok()).toBe(true);
      await refreshRole(page, target.teamId);
    };

    const masterName = 'Permission test master';
    await createMaster(page, masterName);
    await dragMasterToCanvas(page, masterName);
    const masterCard = page
      .getByTestId(/^screen-spec-master-card-/)
      .filter({ hasText: masterName });
    const libraryItem = masterCard.getByTestId(/^screen-spec-library-item-/);
    const masterCreate = page.getByTestId('screen-spec-master-create');
    const masterInput = page.getByTestId('screen-spec-master-label-input');
    const screenName = page.getByTestId('screen-spec-screen-name-input');
    const instanceX = page.getByTestId('screen-spec-instance-x-input');
    const frame = page.getByRole('combobox', { name: /Frame|프레임/i });
    const committedName = await screenName.inputValue();
    await screenName.fill('Uncommitted screen name');
    await changeRole('VIEWER');
    await expect(screenName).not.toBeEditable();
    await expect(screenName).toHaveValue(committedName);
    await screenName.blur();

    await expect(masterCreate).toBeDisabled();
    await expect(libraryItem).toHaveAttribute('draggable', 'false');
    await libraryItem.click();
    await expect(masterInput).toHaveValue(masterName);
    await expect(masterInput).not.toBeEditable();
    await expect(page.getByTestId('screen-spec-master-color-input')).toBeDisabled();
    await expect(instanceX).not.toBeEditable();
    const committedX = await instanceX.inputValue();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Delete');
    await expect(instanceX).toHaveValue(committedX);
    await expect(page.getByRole('button', { name: /Zoom in|확대/i })).toBeEnabled();

    await changeRole('MEMBER');
    await frame.click();
    await expect(page.getByRole('listbox')).toBeVisible();
    await changeRole('VIEWER');
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(frame).toBeDisabled();

    await changeRole('MEMBER');
    await masterCreate.click();
    const dialog = page.getByRole('dialog');
    const name = dialog.getByRole('textbox');
    await name.fill('Uncommitted master');
    await changeRole('VIEWER');
    await expect(dialog).toBeHidden();
    await expect(masterCreate).toBeDisabled();
    await expect(page.getByText('Uncommitted master', { exact: true })).toHaveCount(0);

    await changeRole('MEMBER');
    await expect(masterCreate).toBeEnabled();
    await expect(dialog).toBeHidden();
    await masterCreate.click();
    await expect(name).toHaveValue('');
  } finally {
    await Promise.all([ownerContext.close(), memberContext.close()]);
  }
});
