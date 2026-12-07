export const Quotes = ({ status }: { status: string }) => (
  <>
    <div className='flex' />
    <p className={status === "ready" ? "grid" : "hidden"} />
  </>
);
