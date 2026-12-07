export interface PickerItem {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly hints?: readonly string[];
  readonly current?: boolean;
}
