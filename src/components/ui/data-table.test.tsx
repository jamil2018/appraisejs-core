// @vitest-environment jsdom

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ColumnDef } from '@tanstack/react-table'
import { Profiler, type ReactNode } from 'react'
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
  it('keeps pagination responsive after server search results refresh', async () => {
    const user = userEvent.setup()
    const data = Array.from({ length: 11 }, (_, index) => ({ id: String(index), name: 'Run ' + index }))
    // Bound the regression: a render/reset loop otherwise starves the test timer.
    let renders = 0
    const view = (rows: TableRow[]) => (
      <Profiler
        id="results"
        onRender={() => {
          if (++renders > 50) throw new Error('Server search table did not settle')
        }}
      >
        <DataTable
          columns={columns}
          data={rows}
          filterColumn="name"
          filterPlaceholder="Search runs"
          tableLabel="Test runs"
          searchToolbar={<input aria-label="Server search" />}
        />
      </Profiler>
    )
    const { rerender } = render(view(data))
    rerender(view([...data]))
    await user.click(screen.getByRole('button', { name: 'Go to next page' }))
    expect(screen.getByText('Run 10')).toBeVisible()
    expect(screen.getByText('Page 2 of 2')).toBeVisible()
  })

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
        tableLabel="Test scenarios"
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
        tableLabel="Test scenarios"
        columns={columns}
        data={[]}
        filterColumn="name"
        filterPlaceholder="Search names"
        showSelectedRows={false}
      />,
    )

    expect(screen.getByRole('region', { name: 'Test scenarios' })).toHaveAttribute('tabindex', '0')
  })

  it('restores filters and selection only in the same collection and project', async () => {
    const user = userEvent.setup()
    const renderView = (viewKey: string) =>
      render(
        <DataTable
          tableLabel="Test scenarios"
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
