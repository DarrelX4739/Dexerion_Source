// Read-only diagnostic. Compile with an actual Windows SDK/WDK; never score.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winternl.h>
#include <d3dkmthk.h>
#include <array>
#include <charconv>
#include <cstdint>
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <string_view>

static bool parse(const char* start, int base, std::uint32_t& out) {
    const std::string_view value(start);
    if (value.empty() || value.size() > (base == 16 ? 8u : 2u)) return false;
    const auto [end, err] = std::from_chars(value.data(), value.data()+value.size(), out, base);
    return err == std::errc{} && end == value.data()+value.size();
}
struct Adapter {
    D3DKMT_HANDLE value{};
    ~Adapter() { if (value) { D3DKMT_CLOSEADAPTER x{}; x.hAdapter=value; D3DKMTCloseAdapter(&x); } }
    Adapter()=default;
    Adapter(const Adapter&)=delete;
    Adapter& operator=(const Adapter&)=delete;
};

int main(int argc, char** argv) {
    if (argc==2 && std::string_view(argv[1])=="--describe-abi") {
        std::printf("{\"openBytes\":%zu,\"openLuidOffset\":%zu,\"openHandleOffset\":%zu,"
            "\"closeBytes\":%zu,\"queryBytes\":%zu,\"queryHandleOffset\":%zu,"
            "\"queryKindOffset\":%zu,\"queryDataOffset\":%zu,\"querySizeOffset\":%zu,"
            "\"nodeBytes\":%zu,\"packedOrdinalOffset\":%zu,\"nodeTypeOffset\":%zu,"
            "\"nativeQueryKind\":%d,\"engineTypeMax\":%d}\n",
            sizeof(D3DKMT_OPENADAPTERFROMLUID),offsetof(D3DKMT_OPENADAPTERFROMLUID,AdapterLuid),
            offsetof(D3DKMT_OPENADAPTERFROMLUID,hAdapter),sizeof(D3DKMT_CLOSEADAPTER),
            sizeof(D3DKMT_QUERYADAPTERINFO),offsetof(D3DKMT_QUERYADAPTERINFO,hAdapter),
            offsetof(D3DKMT_QUERYADAPTERINFO,Type),offsetof(D3DKMT_QUERYADAPTERINFO,pPrivateDriverData),
            offsetof(D3DKMT_QUERYADAPTERINFO,PrivateDriverDataSize),sizeof(D3DKMT_NODEMETADATA),
            offsetof(D3DKMT_NODEMETADATA,NodeOrdinalAndAdapterIndex),
            offsetof(D3DKMT_NODEMETADATA,NodeData)+offsetof(DXGK_NODEMETADATA,EngineType),
            static_cast<int>(KMTQAITYPE_NODEMETADATA),static_cast<int>(DXGK_ENGINE_TYPE_MAX));
        return 0;
    }
    // A previously observed same-session LUID is necessary. This tool does not
    // itself prove monitor ownership or select a hardware adapter.
    std::uint32_t high=0, low=0, count=0;
    if (argc!=5 || std::string_view(argv[1])!="--metadata-only"
        || !parse(argv[2],16,high) || !parse(argv[3],16,low)
        || !parse(argv[4],10,count) || !(high||low) || count<1 || count>16) return 2;
    static_assert(sizeof(LUID)==8 && sizeof(D3DKMT_HANDLE)==4 && sizeof(LONG)==4);
    static_assert(sizeof(D3DKMT_NODEMETADATA) <= 1024);
    D3DKMT_OPENADAPTERFROMLUID input{};
    input.AdapterLuid.LowPart=low;
    std::memcpy(&input.AdapterLuid.HighPart,&high,sizeof(high));
    if (D3DKMTOpenAdapterFromLuid(&input)!=0 || input.hAdapter==0) return 3;
    Adapter active;
    active.value=input.hAdapter;
    std::array<int,16> types{};
    for (unsigned node=0;node<count;++node) {
        D3DKMT_NODEMETADATA data{};
        // Physical index 0 only; high word 0, low word exact ordinal.
        data.NodeOrdinalAndAdapterIndex=node;
        data.NodeData.EngineType=DXGK_ENGINE_TYPE_MAX;
        D3DKMT_QUERYADAPTERINFO request{};
        request.hAdapter=active.value;
        request.Type=KMTQAITYPE_NODEMETADATA;
        request.pPrivateDriverData=&data;
        request.PrivateDriverDataSize=static_cast<UINT>(sizeof(data));
        if (D3DKMTQueryAdapterInfo(&request)!=0 || data.NodeOrdinalAndAdapterIndex!=node)
            return 4;  // Not a complete inventory. Emit no partial success.
        const int type=static_cast<int>(data.NodeData.EngineType);
        if (type<0 || type>=static_cast<int>(DXGK_ENGINE_TYPE_MAX)) return 5;
        types[node]=type;
    }
    std::printf("{\"method\":\"wddm-node-metadata\",\"physicalIndex\":0,\"types\":[");
    for (unsigned node=0;node<count;++node) std::printf("%s%d",node?",":"",types[node]);
    std::printf("],\"timed\":false,\"scored\":false}\n");
    return 0;
}
