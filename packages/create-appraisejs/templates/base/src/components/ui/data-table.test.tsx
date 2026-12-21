// @vitest-environment jsdom

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ColumnDef } from '@tanstack/react-table'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { Checkbox } from '@/components/ui/checkbox'

import { DataTable } from './data-table'

const { toast } = vi.hoisted(() => ({
  toast: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

vi.mock('@/hooks/use-toast', () => ({
  toast,
}))

type TableRow = {
  id: string
  name: string
}

const columns: ColumnDef<TableRow>[] = [
  {
    id: 'select',
    header: 'Select',
    cell: ({ row }) => (
      <Checkbox
        aria-label={`Select ${row.original.name}`}
        checked={row.getIsSelected()}
        onCheckedChange={value => row.toggleSelected(Boolean(value))}
      />
    ),
  },
  {
    accessorKey: 'name',
    header: 'Name',
  },
]

describe('DataTable', () => {
  it('enables row actions from a single selected row and deletes the selected id', async () => {
    const user = userEvent.setup()
    const deleteAction = vi.fn().mockResolvedValue({
      status: 200,
      message: 'Deleted',
    })

    render(
      <DataTable
        columns={columns}
        data={[
          { id: 'row-1', name: 'Smoke' },
          { id: 'row-2', name: 'Regression' },
        ]}
        filterColumn="name"
        filterPlaceholder="Search names"
        tableLabel="Tags"
        modifyLink="/tags/modify"
        viewLink="/tags/view"
        deleteAction={deleteAction}
      />,
    )

    expect(screen.getByRole('region', { name: 'Tags' })).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('button', { name: 'Edit selected item' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'View selected item' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Delete selected item(s)' })).toBeDisabled()

    await user.click(screen.getByRole('checkbox', { name: 'Select Smoke' }))

    expect(screen.getByRole('link', { name: 'Edit selected item' })).toHaveAttribute('href', '/tags/modify/row-1')
    expect(screen.getByRole('link', { name: 'View selected item' })).toHaveAttribute('href', '/tags/view/row-1')

    await user.click(screen.getByRole('button', { name: 'Delete selected item(s)' }))
    await user.click(screen.getByRole('button', { name: /^delete$/i }))

    await waitFor(() => {
      expect(deleteAction).toHaveBeenCalledWith(['row-1'])
    })

    expect(toast).toHaveBeenCalledWith({
      title: 'Item(s) deleted successfully',
    })
  })

  it('filters rows from the search input', async () => {
    const user = userEvent.setup()

    render(
      <DataTable
        tableLabel="Test cases"
        columns={columns}
        data={[
          { id: 'row-1', name: 'Smoke' },
          { id: 'row-2', name: 'Regression' },
        ]}
        filterColumn="name"
        filterPlaceholder="Search names"
      />,
    )

    await user.type(screen.getByPlaceholderText('Search names'), 'missing')

    expect(screen.getByText('No results.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Clear search' }))

    expect(screen.getByRole('textbox', { name: 'Search names' })).toHaveValue('')
    expect(screen.getByRole('textbox', { name: 'Search names' })).toHaveFocus()
    expect(screen.getByText('Smoke')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
  })

  it('contains wide table content in a keyboard-focusable scroll region', () => {
    render(
      <DataTable
        tableLabel="Test cases"
        columns={columns}
        data={[]}
        filterColumn="name"
        filterPlaceholder="Search names"
        showSelectedRows={false}
      />,
    )

    expect(screen.getByRole('region', { name: 'Test cases' })).toHaveAttribute('tabindex', '0')
  })

  it('restores filters and selection only in the same collection and project', async () => {
    const user = userEvent.setup()
    const renderView = (viewKey: string) =>
      render(
        <DataTable
          tableLabel="Test cases"
          columns={columns}
          data={[
            { id: 'row-1', name: 'Smoke' },
            { id: 'row-2', name: 'Regression' },
          ]}
          filterColumn="name"
          filterPlaceholder="Search cases"
          viewKey={viewKey}
        />,
      )

    const first = renderView('test-cases:project-a')
    await user.type(screen.getByRole('textbox', { name: 'Search cases' }), 'Smoke')
    await user.click(screen.getByRole('checkbox', { name: 'Select Smoke' }))
    first.unmount()

    const other = renderView('test-cases:project-b')
    expect(screen.getByRole('textbox', { name: 'Search cases' })).toHaveValue('')
    expect(screen.getByRole('checkbox', { name: 'Select Smoke' })).not.toBeChecked()
    other.unmount()

    renderView('test-cases:project-a')
    expect(screen.getByRole('textbox', { name: 'Search cases' })).toHaveValue('Smoke')
    expect(screen.getByRole('checkbox', { name: 'Select Smoke' })).toBeChecked()
  })
})

it.each([
  [409, 'Protected history', 'Protected history'],
  [500, 'internal stack /private/path', 'Unable to delete the selected records. Refresh the list and try again.'],
] as const)('shows a safe bulk refusal and retains selection for status %i', async (status, error, description) => {
  const user = userEvent.setup()
  render(
    <DataTable
      columns={columns}
      data={[{ id: 'one', name: 'Only' }]}
      tableLabel="Modules"
      filterColumn="name"
      filterPlaceholder="Search modules"
      deleteAction={async () => ({ status, success: false, error })}
    />,
  )
  await user.click(screen.getByRole('checkbox', { name: 'Select Only' }))
  await user.click(screen.getByRole('button', { name: 'Delete selected item(s)' }))
  await user.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() =>
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', description })),
  )
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.getByRole('checkbox', { name: 'Select Only' })).toBeChecked()
})

it('keeps the current page when selecting a row with an external search toolbar', async () => {
  const user = userEvent.setup()
  const data = Array.from({ length: 11 }, (_, i) => ({ id: String(i), name: `Run ${i + 1}` }))
  render(
    <DataTable
      columns={columns}
      data={data}
      filterColumn="name"
      filterPlaceholder="Search names"
      tableLabel="Runs"
      searchToolbar={<input aria-label="Search runs" />}
    />,
  )

  await user.click(screen.getByRole('button', { name: 'Go to next page' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Run 11' }))
  expect(screen.getByRole('checkbox', { name: 'Select Run 11' })).toBeChecked()
  expect(screen.getByText('1 of 11 row(s) selected.')).toBeVisible()
})
