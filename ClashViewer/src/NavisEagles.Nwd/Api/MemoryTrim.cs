namespace NavisEagles.Nwd.Api;

/// <summary>
/// Gives memory back to Windows after heavy work. Opening a file, or loading every object of a big model into a 3D
/// view, passes hundreds of megabytes through the program; .NET keeps that room for later, so the program looked
/// twice its real size in Task Manager. Once the program has been quiet for a few seconds after such work, one
/// compacting collection returns it (measured on a 108-test station NWD: 1.8 GB down to 0.7 GB, with the same data
/// still in memory).
/// </summary>
public static class MemoryTrim
{
    const long Worth = 256L << 20;   // bytes allocated since the last trim that make one worth it
    static readonly object gate = new();
    static Timer? timer;
    static long allocatedAtTrim = GC.GetTotalAllocatedBytes();

    /// <summary>Heavy work was just done: trim once the program has been quiet for a moment.</summary>
    public static void Soon(int quietMs = 4000)
    {
        if (GC.GetTotalAllocatedBytes() - allocatedAtTrim < Worth) return;
        lock (gate)
        {
            timer ??= new Timer(_ => Trim());
            timer.Change(quietMs, Timeout.Infinite);   // a later call pushes it back
        }
    }

    static void Trim()
    {
        allocatedAtTrim = GC.GetTotalAllocatedBytes();
        GC.Collect(2, GCCollectionMode.Aggressive, blocking: true, compacting: true);
    }
}
